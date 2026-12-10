const asistenciaRepo = require('../repos/asistenciaRepo');
const inscriptoLocalRepo = require('../repos/inscriptoLocalRepo');
const cursoLocalRepo = require('../repos/cursoLocalRepo');
const cursoLocalService = require('./cursoLocalService');
const encuentroService = require('./encuentroService');
const presentismo = require('../utils/presentismo');

const BAJA = 'Baja de Inscripción';

class AsistenciaService {
    // Curso, encuentros, total de encuentros e inscriptos: lo que necesita la regla de presentismo.
    async contextoPresentismo(cursoLocal) {
        const [encuentros, inscriptos] = await Promise.all([
            encuentroService.getPorCursoId(cursoLocal._id),
            inscriptoLocalRepo.getPorCursoId(cursoLocal._id)
        ]);
        return {
            encuentros: encuentros || [],
            inscriptos: inscriptos || [],
            total: presentismo.totalEncuentros(cursoLocal, encuentros || [])
        };
    }

    // Pone Ausente (automática) a quien ya no puede llegar al 80 % y está "Sin Calificar", y
    // revierte a "Sin Calificar" a quien recuperó la posibilidad si el Ausente lo había puesto el
    // sistema. Una calificación elegida por el formador (incluida la Baja) nunca se pisa.
    // Es idempotente: se puede llamar cuantas veces haga falta.
    // En un curso cerrado o con las notas ya enviadas a ABC no cambia nada (quedaría distinto
    // de lo que tiene ABC), salvo con forzar: true, justo antes de un nuevo envío.
    async aplicarReglaPresentismo(cursoLocal, { forzar = false } = {}) {
        const yaCerrado = cursoLocal?.cierreAdministrativo?.cerrado || cursoLocal?.calificaciones?.estado === 'enviado';
        if (yaCerrado && !forzar) return 0;

        const { encuentros, inscriptos, total } = await this.contextoPresentismo(cursoLocal);
        const cambios = [];

        for (const ins of inscriptos) {
            if (ins.calificacion === BAJA) continue;
            const { sinPosibilidad } = presentismo.evaluar(ins, encuentros, total);

            // Solo se completa lo que nadie definió: una calificación elegida por el formador no se pisa.
            const sinCalificar = !ins.calificacion || ins.calificacion === 'Sin Calificar';
            if (sinPosibilidad && sinCalificar) {
                cambios.push({ _id: ins._id, calificacion: 'Ausente', calificacionAutomatica: true });
            } else if (!sinPosibilidad && ins.calificacionAutomatica) {
                cambios.push({ _id: ins._id, calificacion: 'Sin Calificar', calificacionAutomatica: false });
            }
        }

        await inscriptoLocalRepo.setCalificacionesPorId(cambios);
        return cambios.length;
    }
    async postAsistenciaEncuentro(cursoId, data) {
        try {
            // 1. Buscamos el encuentro por número y cursoId para obtener su _id interno
            const encuentro = await encuentroService.getUnoPorNumeroCursoId(cursoId, data.encuentroNumero);
            if (!encuentro) throw new Error('Encuentro no encontrado para el curso');

            // 2. Guardamos las asistencias usando el repo (que ya filtra por DNI)
            const resultado = await asistenciaRepo.postAsistenciaEncuentro(encuentro._id, data.asistencias, cursoId);

            return resultado;
        } catch (error) {
            console.error('Error en AsistenciaService.postAsistenciaEncuentro:', error.message);
            throw error;
        }
    }

    // Guarda de una vez lo editado en la planilla (tabla de asistencias y calificaciones).
    //   asistencias:    [{ idInscripcionOficial, encuentroId, estado: 'Presente'|'Ausente' }]
    //   calificaciones: [{ idInscripcionOficial, calificacion }]
    // Reglas:
    //   - En cada encuentro tomado (con algún registro, guardado o en esta edición), quien
    //     quedó sin marcar se completa como Ausente.
    //   - Un Presente en un encuentro posterior a haber superado las faltas permitidas (contando
    //     solo los encuentros anteriores, ya con lo editado) no se registra y se informa.
    //   - Las calificaciones se aceptan recién con la asistencia completa (todos los encuentros
    //     tomados). "Baja de Inscripción" se acepta siempre. A quien no llega, solo Ausente o Baja.
    async guardarPlanilla(cursoLocal, { asistencias = [], calificaciones = [] } = {}) {
        if (cursoLocal?.cierreAdministrativo?.cerrado) {
            const err = new Error('El curso está cerrado: no se puede modificar la asistencia ni las calificaciones.');
            err.statusCode = 409;
            throw err;
        }

        const ctx = await this.contextoPresentismo(cursoLocal);
        const porId = new Map(ctx.inscriptos.map(i => [String(i.idInscripcionOficial), i]));
        const encIds = new Set(ctx.encuentros.map(e => String(e._id)));
        const nombre = (ins) => `${ins.apellido}, ${ins.nombres}`;

        // 1. Estado final pedido: lo guardado, pisado por lo editado.
        const pedido = new Map(); // `${insId}|${encId}` -> estado
        for (const a of (Array.isArray(asistencias) ? asistencias : [])) {
            const insId = String(a.idInscripcionOficial);
            const encId = String(a.encuentroId);
            if (!porId.has(insId) || !encIds.has(encId)) continue; // otro curso o encuentro inexistente
            pedido.set(`${insId}|${encId}`, a.estado === 'Presente' ? 'Presente' : 'Ausente');
        }

        const tomados = presentismo.encuentrosTomados(ctx.inscriptos, ctx.encuentros);
        for (const clave of pedido.keys()) tomados.add(clave.split('|')[1]);

        // Asistencia combinada de cada inscripto (guardado + editado), para evaluar el 80 %.
        const combinada = new Map();
        for (const ins of ctx.inscriptos) {
            const insId = String(ins.idInscripcionOficial);
            const regs = new Map((ins.asistencia || []).map(r => [String(r.encuentroId), r.estado]));
            for (const [clave, estado] of pedido) {
                const [i, e] = clave.split('|');
                if (i === insId) regs.set(e, estado);
            }
            // Autocompletar: en los encuentros tomados, quien no tiene registro queda Ausente.
            const autocompletados = [];
            for (const encId of tomados) {
                if (!regs.has(encId)) { regs.set(encId, 'Ausente'); autocompletados.push(encId); }
            }
            combinada.set(insId, { ins, regs, autocompletados });
        }

        // 2. Qué se escribe, encuentro por encuentro.
        const porEncuentro = new Map(); // encId -> [{ idInscripcionOficial, estado }]
        const bloqueados = [];
        let autocompletadas = 0;
        for (const [insId, { ins, regs, autocompletados }] of combinada) {
            // Para decidir si un Presente se descarta se cuentan las faltas guardadas y las marcadas
            // a mano, NO las autocompletadas: un supuesto no puede borrar un presente real.
            const regsReales = new Map([...regs].filter(([encuentroId]) => !autocompletados.includes(encuentroId)));
            const guardado = new Map((ins.asistencia || []).map(r => [String(r.encuentroId), r.estado]));

            for (const [encId, estado] of regs) {
                if (guardado.get(encId) === estado) continue; // sin cambio
                // No se registra un Presente en un encuentro posterior a quedar afuera del 80 %
                // (mirando solo los encuentros anteriores: la falta que lo dejó afuera sí se puede
                // corregir). Sus ausentes sí se registran: si no, quien nunca fue quedaría sin faltas.
                if (estado === 'Presente' &&
                    presentismo.bloqueadoEn(regsReales, ctx.encuentros, ctx.total, encId)) {
                    bloqueados.push(nombre(ins));
                    continue;
                }
                if (!porEncuentro.has(encId)) porEncuentro.set(encId, []);
                porEncuentro.get(encId).push({ idInscripcionOficial: insId, estado });
                if (autocompletados.includes(encId)) autocompletadas += 1;
            }
        }

        let asistenciasGuardadas = 0;
        for (const [encId, lista] of porEncuentro) {
            await asistenciaRepo.postPorIdInscripcionOficial(encId, lista);
            asistenciasGuardadas += lista.length;
        }

        // 3. Calificaciones, con la asistencia ya guardada.
        const despues = await this.contextoPresentismo(cursoLocal);
        const completa = presentismo.asistenciaCompleta(despues.inscriptos, despues.encuentros, despues.total);
        const despuesPorId = new Map(despues.inscriptos.map(i => [String(i.idInscripcionOficial), i]));

        const cambiosCal = [];
        const rechazadas = [];
        for (const cal of (Array.isArray(calificaciones) ? calificaciones : [])) {
            const ins = despuesPorId.get(String(cal.idInscripcionOficial));
            if (!ins || !cal.calificacion || cal.calificacion === ins.calificacion) continue;

            if (![BAJA, 'Sin Calificar'].includes(cal.calificacion)) {
                if (!completa) {
                    rechazadas.push({ nombre: nombre(ins), motivo: 'Todavía faltan asistencias por tomar.' });
                    continue;
                }
                const { sinPosibilidad } = presentismo.evaluar(ins, despues.encuentros, despues.total);
                if (sinPosibilidad && cal.calificacion !== 'Ausente') {
                    rechazadas.push({ nombre: nombre(ins), motivo: `No llega al ${presentismo.PORCENTAJE_MINIMO} % de asistencia.` });
                    continue;
                }
            }
            cambiosCal.push({ _id: ins._id, calificacion: cal.calificacion, calificacionAutomatica: false });
        }
        await inscriptoLocalRepo.setCalificacionesPorId(cambiosCal);
        // Si ya estaba enviado a ABC, vuelve a quedar pendiente para reenviar.
        if (cambiosCal.length) await cursoLocalRepo.marcarCalificacionesModificadas(cursoLocal._id);
        await this.aplicarReglaPresentismo(cursoLocal);

        return {
            asistenciasGuardadas,
            autocompletadas,
            bloqueados,
            calificacionesGuardadas: cambiosCal.length,
            rechazadas,
            asistenciaCompleta: completa
        };
    }

    // Guarda la asistencia de un encuentro (modal "por encuentro"). Usa guardarPlanilla para que
    // las reglas sean las mismas que al editar la tabla: autocompleta Ausente, descarta el
    // Presente de quien ya no llega al 80 % y recalcula las calificaciones.
    async postPorIdInscripcionOficial(idOfertaOficial, encuentroNumero, asistencias) {
        try {
            const cursoLocal = await cursoLocalService.getPorIdOfertaOficial(idOfertaOficial);
            if (!cursoLocal) throw new Error('Curso no encontrado.');

            // 1. Buscamos el encuentro por número y cursoId para obtener su _id interno
            const encuentro = await encuentroService.getUnoPorNumeroCursoId(cursoLocal._id, encuentroNumero);

            if (!encuentro) throw new Error('Encuentro no encontrado para el curso');

            // 2. Se guarda con las mismas reglas que la planilla: quien no tiene registro en este
            //    encuentro o en otro ya tomado queda Ausente (incluido quien ya no llega al 80 %),
            //    y a quien no llega no se le registra un Presente. Al final recalcula calificaciones.
            const lista = (Array.isArray(asistencias) ? asistencias : []).map(a => ({
                idInscripcionOficial: a.idInscripcionOficial,
                encuentroId: encuentro._id,
                estado: a.estado
            }));
            const resultado = await this.guardarPlanilla(cursoLocal, { asistencias: lista });

            return {
                resultado,
                bloqueados: [...new Set(resultado.bloqueados)],
                autocompletadas: resultado.autocompletadas
            };
        } catch (error) {
            console.error('Error en AsistenciaService.postPorIdInscripcionOficial:', error.message);
            throw error;
        }
    }

    // async postAsistenciaCursante(data) {
    //         try {
    //             const curso = await cursoLocalService.getPorIdOfertaOficial(data.idOfertaOficial);
    //             //console.log('Curso obtenido para idOfertaOficial', data.idOfertaOficial, ':', curso);
    //             if (!curso) throw new Error('Curso no encontrado');
    //             return await asistenciaService.postAsistenciaEncuentro(curso._id, data);
    //         } catch (error) {
    //             console.error('Error al guardar la asistencia:', error);
    //             throw error;
    //         }
    //     }

    async delAsistenciaDeEncuentro(encuentroId, cursoId) {
        try {
            const resultado = await asistenciaRepo.delAsistenciaDeEncuentro(encuentroId);
            
            // Si borramos un encuentro, también hay que recalcular para que el % baje o suba
            if (cursoId) {
                await asistenciaRepo.recalcularEstadisticas(cursoId);
            }

            return resultado;
        } catch (error) {
            console.error('Error en AsistenciaService.delAsistenciaDeEncuentro:', error.message);
            throw error;
        }
    }
}

module.exports = new AsistenciaService();