// inscriptoLocalService
const cheerio = require('cheerio');
const cursoLocalService = require('../services/cursoLocalService')
const inscriptoLocalRepo = require('../repos/inscriptoLocalRepo');
const inscriptoExternoService = require('../services/inscriptoExternoService')
const Delay = require('../utils/dalay')
const CuilHelper = require('../utils/cuilHelper');

class InscriptoLocalService {

    
    // Lee la ficha del inscripto en ABC (moddocente.php) y devuelve sus campos,
    // o null si no se pudo leer una ficha válida (error de red, sesión vencida,
    // página de login, ficha sin CUIL). Nunca devuelve una ficha vacía como si fuera buena.
    async _obtenerDetallesFormulario(idInscripcionOficial, idOfertaOficial) {
        try {
            const response = await inscriptoExternoService.getDetalleCursantePorIdInscripcion(
                idInscripcionOficial,
                idOfertaOficial
            );
            const html = typeof response?.data === 'string' ? response.data : '';
            if (!html || html.includes('Inicio de Sesión')) return null;

            const $ = cheerio.load(html);
            const datos = {};

            $('input').each((i, el) => {
                const name = $(el).attr('name');
                if (name) datos[name] = ($(el).val() || '').trim();
            });
            $('select').each((i, el) => {
                const name = $(el).attr('name');
                if (name) datos[name] = ($(el).find('option:selected').val() || '').trim();
            });
            $('textarea').each((i, el) => {
                const name = $(el).attr('name');
                if (name) datos[name] = ($(el).text() || '').trim();
            });

            // El CUIL lo completa ABC (es de solo lectura en la ficha): si no está, no es una ficha válida.
            const cuil = String(datos.cuil || '').replace(/\D/g, '');
            if (cuil.length !== 11) return null;
            datos.cuil = cuil;

            return datos;
        } catch (error) {
            console.error(`No se pudo leer la ficha de la inscripción ${idInscripcionOficial}:`, error.message);
            return null;
        }
    }

    // Datos personales que salen de la ficha de ABC (y, si está, de la fila de la lista).
    _datosPersonalesDesdeFicha(detalles, raw = []) {
        return {
            cuil: detalles.cuil,
            dni: CuilHelper.extraerDNI(detalles.cuil),
            apellido: (detalles.apelnom || raw[1] || '').trim().toUpperCase(),
            nombres: (detalles.nombres || '').trim().toUpperCase(),
            fechaNacimiento: detalles.fechanac ? new Date(detalles.fechanac) : null,

            domicilio: (detalles.domicilio || '').trim().toUpperCase(),
            telefono: detalles.telefono || '',
            email: (detalles.email || raw[3] || '').trim().toLowerCase(),
            emailAlternativo: (detalles.emailalt || '').trim().toLowerCase(),

            codigoCiudad: detalles.cbx_ciudad || '',
            anioEgreso: detalles.anioegre || '',

            iddocenteOficial: detalles.iddocente || '',
            idCursoOficial: detalles.idcurso || '',
            anioInscripcion: detalles.anio || '',
            cohorte: detalles.cohorte || ''
        };
    }

    // Agrega a la base local los inscriptos nuevos de ABC y completa los que quedaron
    // guardados sin datos. Cada inscripto se guarda apenas se lee su ficha: si el proceso
    // se corta, lo ya hecho queda guardado. Una ficha que no se puede leer no se guarda:
    // se informa en `fallidos` y se reintenta en la próxima sincronización.
    async vincularColeccion(dataArray, idOfertaOficial, usuarioEmail) {
        const cursoLocal = await cursoLocalService.getPorIdOfertaOficial(idOfertaOficial);
        if (!cursoLocal) throw new Error('Curso no encontrado en la base local.');

        const existentes = await inscriptoLocalRepo.getPorCursoId(cursoLocal._id);
        const idsExistentes = new Set(existentes.map(e => String(e.idInscripcionOficial)));

        const vistos = new Set();
        const nuevos = (Array.isArray(dataArray) ? dataArray : []).filter(raw => {
            const id = String(raw?.[0] ?? '');
            if (!id || idsExistentes.has(id) || vistos.has(id)) return false;
            vistos.add(id);
            return true;
        });
        const incompletos = await inscriptoLocalRepo.getIncompletosPorCursoId(cursoLocal._id);

        const tareas = [
            ...nuevos.map(raw => ({ tipo: 'nuevo', id: String(raw[0]), nombre: raw[1] || '', raw })),
            ...incompletos.map(e => ({
                tipo: 'completar',
                id: String(e.idInscripcionOficial),
                nombre: [e.apellido, e.nombres].filter(Boolean).join(', '),
                _id: e._id
            }))
        ];

        const resultado = { count: 0, completados: 0, fallidos: [] };
        if (tareas.length === 0) {
            return { ...resultado, message: 'No hay inscriptos nuevos ni datos para completar.' };
        }

        console.log(`📥 Curso ${idOfertaOficial}: ${nuevos.length} nuevo/s y ${incompletos.length} para completar.`);

        for (let i = 0; i < tareas.length; i++) {
            const tarea = tareas[i];
            const detalles = await this._obtenerDetallesFormulario(tarea.id, idOfertaOficial);

            if (!detalles) {
                resultado.fallidos.push({ id: tarea.id, nombre: tarea.nombre, motivo: 'No se pudo leer la ficha en el sitio oficial.' });
            } else {
                const personales = this._datosPersonalesDesdeFicha(detalles, tarea.raw);
                try {
                    if (tarea.tipo === 'nuevo') {
                        await inscriptoLocalRepo.crear({
                            ...personales,
                            idInscripcionOficial: tarea.id,
                            cursoId: cursoLocal._id,
                            idOfertaOficial: cursoLocal.idOfertaOficial,
                            localidad: (tarea.raw[2] || '').trim().toUpperCase(),
                            creadoPor: usuarioEmail,
                            calificacion: 'Sin Calificar',
                            encuentros: [],
                            totalEncuentros: 0,
                            asistenciasPresentes: 0,
                            porcentajeAsistencia: 0
                        });
                        resultado.count += 1;
                    } else {
                        await inscriptoLocalRepo.actualizarDatosPersonales(tarea._id, personales);
                        resultado.completados += 1;
                    }
                } catch (error) {
                    if (error?.code === 11000) {
                        // Otra sincronización lo guardó mientras tanto: no es un error.
                        console.log(`ℹ️ La inscripción ${tarea.id} ya estaba guardada.`);
                    } else {
                        console.error(`Error guardando la inscripción ${tarea.id}:`, error.message);
                        resultado.fallidos.push({ id: tarea.id, nombre: tarea.nombre, motivo: 'No se pudo guardar en la base local.' });
                    }
                }
            }

            // Pausa entre fichas para no saturar el sitio oficial.
            if (i < tareas.length - 1) {
                await Delay.random(1500, 3500);
            }
        }

        console.log(`✅ Curso ${idOfertaOficial}: ${resultado.count} agregado/s, ${resultado.completados} completado/s, ${resultado.fallidos.length} sin poder leer.`);

        const partes = [`${resultado.count} inscripto/s nuevo/s`];
        if (resultado.completados) partes.push(`${resultado.completados} completado/s`);
        if (resultado.fallidos.length) partes.push(`${resultado.fallidos.length} sin poder leer`);
        return { ...resultado, message: partes.join(', ') + '.' };
    }

    async contarIncompletos(cursoId) {
        return await inscriptoLocalRepo.contarIncompletosPorCursoId(cursoId);
    }

    async getIdInscripcionPorCursoId(ofertaId) {
            try {
                return await inscriptoLocalRepo.getIdInscripcionPorCursoId(ofertaId)
            } catch (error) {
                console.error('Error obteniendo cursos por clave de cargo y CIIE:', error.message)
                throw error;
            }
        }

    async getPorIdOfertaOficial(ofertaId) {
            try {
                return await inscriptoLocalRepo.getPorIdOfertaOficial(ofertaId)
            } catch (error) {
                console.error('Error obteniendo cursos por clave de cargo y CIIE:', error.message)
                throw error;
            }
        }
    
    async getPorCursoId(cursoId) {
        try {
            const inscriptosLocales = await inscriptoLocalRepo.getPorCursoId(cursoId);

            // Configuramos el comparador para español
            // 'es' indica español, sensitivity: 'base' compararía a=á, 
            // pero por defecto (sin sensitivity base) diferencia acentos correctamente según la RAE.
            const collator = new Intl.Collator('es', { 
                numeric: true, 
                sensitivity: 'accent' 
            });

            inscriptosLocales.sort((a, b) => {
                // 1. Comparar por Apellido
                let comparacion = collator.compare(a.apellido || '', b.apellido || '');
                
                // 2. Si los apellidos son iguales, comparar por Nombres
                if (comparacion === 0) {
                    comparacion = collator.compare(a.nombres || '', b.nombres || '');
                }

                // 3. Si nombres y apellidos son iguales, comparar por DNI
                if (comparacion === 0) {
                    comparacion = collator.compare(a.dni || '', b.dni || '');
                }

                return comparacion;
            });

            return inscriptosLocales;

        } catch (error) {
            console.error('Error obteniendo inscriptos ordenados:', error.message);
            throw error;
        }
    }

    async buscarCursantePorValor(valor, cursoId) {
        try {
            const limpio = (valor || '').replace(/\D/g, '');
            if (!limpio) return { datos: null, yaInscriptoEnCurso: false };

            const encontrado = await inscriptoLocalRepo.buscarUltimoPorDniOCuil(limpio);

            let yaInscriptoEnCurso = false;
            if (cursoId) {
                const dniAConsultar = encontrado?.dni || limpio;
                const existente = await inscriptoLocalRepo.existeEnCurso(cursoId, dniAConsultar);
                yaInscriptoEnCurso = !!existente;
            }

            return {
                datos: encontrado ? {
                    dni: encontrado.dni || '',
                    cuil: encontrado.cuil || '',
                    apellido: encontrado.apellido || '',
                    nombres: encontrado.nombres || '',
                    fechaNacimiento: encontrado.fechaNacimiento
                        ? new Date(encontrado.fechaNacimiento).toISOString().slice(0, 10)
                        : '',
                    domicilio: encontrado.domicilio || '',
                    telefono: encontrado.telefono || '',
                    email: encontrado.email || '',
                    emailAlternativo: encontrado.emailAlternativo || '',
                    localidad: encontrado.localidad || '',
                    anioEgreso: encontrado.anioEgreso || ''
                } : null,
                yaInscriptoEnCurso
            };
        } catch (error) {
            console.error('Error en InscriptoLocalService.buscarCursantePorValor:', error.message);
            throw error;
        }
    }

    async altaManual(datosForm, idOfertaOficial, usuarioEmail) {
        try {
            const cursoLocal = await cursoLocalService.getPorIdOfertaOficial(idOfertaOficial);
            if (!cursoLocal) throw new Error('No se encontró el curso.');

            const dni = (datosForm.dni || '').replace(/\D/g, '');
            if (!dni) throw new Error('El DNI es obligatorio.');
            const apellido = (datosForm.apellido || '').trim();
            const nombres = (datosForm.nombres || '').trim();
            if (!apellido || !nombres) {
                throw new Error('Apellido y Nombres son obligatorios.');
            }
            const cuil = (datosForm.cuil || '').replace(/\D/g, '');
            if (!cuil) throw new Error('El CUIL es obligatorio para inscribir en el sistema oficial.');
            const email = (datosForm.email || '').trim().toLowerCase();
            if (!email) throw new Error('El email es obligatorio para inscribir en el sistema oficial.');

            const yaExiste = await inscriptoLocalRepo.existeEnCurso(cursoLocal._id, dni);
            if (yaExiste) {
                throw new Error(`${yaExiste.apellido}, ${yaExiste.nombres} (DNI ${dni}) ya está inscripto/a en este curso.`);
            }

            const emailAlternativo = (datosForm.emailAlternativo || '').trim().toLowerCase();

            // 1. Inscripción real en el sistema oficial de ABC
            const resultadoAbc = await inscriptoExternoService.registrarInscripcion({
                apelnom: apellido,
                nombres,
                cuil,
                email,
                conmail: email,
                emailalt: emailAlternativo,
                conemailalt: emailAlternativo,
                telefono: (datosForm.telefono || '').trim(),
                domicilio: (datosForm.domicilio || '').trim(),
                fechanac: datosForm.fechaNacimiento || '',
                anioegre: (datosForm.anioEgreso || '').trim(),
                idcurso: cursoLocal.idCursoOriginal,
                idfechaciie: cursoLocal.idOfertaOficial,
                cohorte: cursoLocal.cohorte ?? '0',
                tipo: 'A',
                couli: '1'
            });

            if (!resultadoAbc.exito) {
                throw new Error(`El sistema oficial rechazó la inscripción: ${resultadoAbc.mensaje}`);
            }

            // 2. Reflejo local, con el idInscripcionOficial real devuelto por ABC
            const nuevoInscripto = {
                idInscripcionOficial: resultadoAbc.idInscripcionOficial,
                cursoId: cursoLocal._id,
                idOfertaOficial: cursoLocal.idOfertaOficial,

                cuil,
                dni,
                apellido: apellido.toUpperCase(),
                nombres: nombres.toUpperCase(),
                fechaNacimiento: datosForm.fechaNacimiento ? new Date(datosForm.fechaNacimiento) : null,

                domicilio: (datosForm.domicilio || '').trim().toUpperCase(),
                telefono: (datosForm.telefono || '').trim(),
                email,
                emailAlternativo,

                localidad: (datosForm.localidad || '').trim().toUpperCase(),
                anioEgreso: (datosForm.anioEgreso || '').trim(),

                anioInscripcion: String(cursoLocal.anio || ''),
                cohorte: String(cursoLocal.cohorte || ''),

                creadoPor: usuarioEmail,
                calificacion: 'Sin Calificar',
                observaciones: 'Inscripción cargada manualmente (no se anotó en término) e informada al sistema oficial de ABC.'
            };

            return await inscriptoLocalRepo.post(nuevoInscripto);
        } catch (error) {
            if (error.code === 11000) {
                throw new Error('Ya existe una inscripción con esos datos.');
            }
            console.error('Error en InscriptoLocalService.altaManual:', error.message);
            throw error;
        }
    }

    // Guarda las calificaciones de un curso. A quien ya no puede llegar al 80 % de asistencia
    // solo se le acepta "Ausente" o "Baja de Inscripción": cualquier otra se ignora.
    async putCalificacion(idOfertaOficial, calificaciones) {
        try {
            const cursoLocal = await cursoLocalService.getPorIdOfertaOficial(idOfertaOficial);
            if (!cursoLocal) {
                throw new Error('Curso no encontrado para la oferta oficial.');
            }

            const asistenciaService = require('./asistenciaService');
            const presentismo = require('../utils/presentismo');
            const contexto = await asistenciaService.contextoPresentismo(cursoLocal);
            const porId = new Map(contexto.inscriptos.map(i => [String(i.idInscripcionOficial), i]));
            // Se califica recién con todas las asistencias tomadas ("Baja de Inscripción", siempre).
            const completa = presentismo.asistenciaCompleta(contexto.inscriptos, contexto.encuentros, contexto.total);

            const cambios = [];
            const rechazadas = [];
            for (const cal of (Array.isArray(calificaciones) ? calificaciones : [])) {
                const ins = porId.get(String(cal.idInscripcionOficial));
                if (!ins || !cal.calificacion || cal.calificacion === ins.calificacion) continue; // otro curso o sin cambio

                if (!completa && !['Baja de Inscripción', 'Sin Calificar'].includes(cal.calificacion)) {
                    rechazadas.push(`${ins.apellido}, ${ins.nombres}`);
                    continue;
                }
                const { sinPosibilidad } = presentismo.evaluar(ins, contexto.encuentros, contexto.total);
                if (sinPosibilidad && !['Ausente', 'Baja de Inscripción'].includes(cal.calificacion)) {
                    rechazadas.push(`${ins.apellido}, ${ins.nombres}`);
                    continue;
                }
                // Una calificación puesta a mano deja de ser automática.
                cambios.push({ _id: ins._id, calificacion: cal.calificacion, calificacionAutomatica: false });
            }

            await inscriptoLocalRepo.setCalificacionesPorId(cambios);
            // Si ya estaba enviado a ABC, vuelve a quedar pendiente para reenviar.
            if (cambios.length) await require('../repos/cursoLocalRepo').marcarCalificacionesModificadas(cursoLocal._id);
            await asistenciaService.aplicarReglaPresentismo(cursoLocal);

            return {
                message: `${cambios.length} calificación/es guardada/s.`,
                guardadas: cambios.length,
                rechazadas
            };
           
        } catch (error) {
            console.error('Error al guardar la calificación:', error);
            throw error;
        }
    }

}

module.exports = new InscriptoLocalService();