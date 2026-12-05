const asistenciaRepo = require('../repos/asistenciaRepo');
const inscriptoLocalRepo = require('../repos/inscriptoLocalRepo');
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

    // Pone Ausente (automática) a quien ya no puede llegar al 80 %, y revierte a
    // "Sin Calificar" a quien recuperó la posibilidad si el Ausente lo había puesto el sistema.
    // No toca a quien está dado de baja. Es idempotente: se puede llamar cuantas veces haga falta.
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

            if (sinPosibilidad && ins.calificacion !== 'Ausente') {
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

    // Guarda la asistencia de un encuentro. A quien ya no puede llegar al 80 % (contando las
    // faltas de los demás encuentros) no se le registra nada en este: se conserva lo que tuviera.
    // No se le guarda Ausente a la fuerza porque, si fue y después se corrige una falta anterior
    // mal cargada, ese Ausente falso le impediría recuperarse.
    // Después aplica la regla de presentismo a las calificaciones del curso.
    async postPorIdInscripcionOficial(idOfertaOficial, encuentroNumero, asistencias) {
        try {
            const cursoLocal = await cursoLocalService.getPorIdOfertaOficial(idOfertaOficial);
            if (!cursoLocal) throw new Error('Curso no encontrado.');

            // 1. Buscamos el encuentro por número y cursoId para obtener su _id interno
            const encuentro = await encuentroService.getUnoPorNumeroCursoId(cursoLocal._id, encuentroNumero);

            if (!encuentro) throw new Error('Encuentro no encontrado para el curso');

            const contexto = await this.contextoPresentismo(cursoLocal);
            const porId = new Map(contexto.inscriptos.map(i => [String(i.idInscripcionOficial), i]));

            const bloqueados = [];
            const validas = (Array.isArray(asistencias) ? asistencias : [])
                .filter(a => porId.has(String(a.idInscripcionOficial))) // solo inscriptos de este curso
                .filter(a => {
                    const ins = porId.get(String(a.idInscripcionOficial));
                    if (!presentismo.evaluar(ins, contexto.encuentros, contexto.total, encuentro._id).sinPosibilidad) return true;
                    if (a.estado === 'Presente') bloqueados.push(`${ins.apellido}, ${ins.nombres}`);
                    return false;
                })
                .map(a => ({
                    idInscripcionOficial: a.idInscripcionOficial,
                    estado: a.estado === 'Presente' ? 'Presente' : 'Ausente'
                }));

            // 2. Guardamos las asistencias
            const resultado = await asistenciaRepo.postPorIdInscripcionOficial(encuentro._id, validas);

            // 3. Con la asistencia nueva, recalculamos quién quedó sin posibilidad
            const calificacionesActualizadas = await this.aplicarReglaPresentismo(cursoLocal);

            return { resultado, bloqueados, calificacionesActualizadas };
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