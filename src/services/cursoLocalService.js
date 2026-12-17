const cargoRepo = require('../repos/cargoRepo');
const cursoLocalRepo = require('../repos/cursoLocalRepo');
const inscriptoLocalRepo = require('../repos/inscriptoLocalRepo');
const cursoExternoRepo = require('../repos/cursoExternoRepo');
const cargoService = require('./cargoService');
const cursoExternoService = require('./cursoExternoService');
const inscriptoExternoService = require('./inscriptoExternoService');
const sesionService = require('./sesionService');
const certificadoExternoService = require('./certificadoExternoService');
const ciieRepo = require('../repos/ciieRepo');
const ciieService = require('./ciieService');
const encuentroRepo = require('../repos/encuentroRepo');
const ofertaAbcService = require('./ofertaAbcService');
const { ejecutarComo } = require('./contextoCiie');
const CursoLocal = require('../models/CursoLocal');
const Cargo = require('../models/Cargo');
const CuilHelper = require('../utils/cuilHelper');
const { urlFirmaFormador, estiloFirmaFormador } = require('../utils/firmaFormador');

// Calificaciones de una versión anterior que ABC no tiene → su equivalente en ABC.
const CALIFICACIONES_VIEJAS = { 'Aprobado': 'Aprobó', 'Desaprobado': 'No acreditó' };

class CursoLocalService {

    // ─── Alta desde formulario propio ────────────────────────────────────────
    async post(data = {}, usuario = {}) {
        console.log('Datos recibidos para alta de curso local:', data);
        const cursoBaseId = this._sanitizeObjectId(data.cursoBaseId);
        const cargoId     = this._sanitizeObjectId(data.cargoId);
        const fechasEncuentrosNormalizadas = this._normalizeFechasEncuentros(data.fechasEncuentros);
        const cantidadEncuentrosCalculada = fechasEncuentrosNormalizadas.length > 0
            ? fechasEncuentrosNormalizadas.length
            : (this._toNumberOrNull(data.cantidadEncuentros) ?? 1);

        if (!cursoBaseId) {
            const err = new Error('El campo cursoBaseId es obligatorio.');
            err.statusCode = 400;
            throw err;
        }
        if (!cargoId) {
            const err = new Error('El campo cargoId es obligatorio.');
            err.statusCode = 400;
            throw err;
        }

        const fechaInicioInscripcion = new Date();
        fechaInicioInscripcion.setDate(fechaInicioInscripcion.getDate() - 1)
        fechaInicioInscripcion.setHours(0, 0, 0, 0)

        const anio = this._toNumberOrNull(data.anio)
            ?? this._anioDesdeEncuentros(fechasEncuentrosNormalizadas) ?? new Date().getFullYear();
        const dispositivo = this._sanitizeString(data.dispositivo) || 'No especificado';
        const ciieId = this._sanitizeObjectId(data.ciieId) || this._sanitizeObjectId(usuario?.referenciaId);
        
        //const itinerarioCalculado = await this._calcularProximoItinerario(ciieId, anio, dispositivo);

        const documento = {
            // Identificadores oficiales
            idOfertaOficial: this._sanitizeString(data.idOfertaOficial), // null hasta que se publique en ABC
            idCursoOriginal: this._sanitizeString(data.idCursoOriginal),
            idCiieOriginal:  this._sanitizeString(data.idCiieOriginal),

            // Datos de la propuesta
            nombrePropuesta:  this._sanitizeString(data.nombrePropuesta)  || 'Sin nombre',
            dispositivo:      dispositivo,
            formadorAbc:      this._sanitizeString(data.formadorAbc)      || 'A designar',
            tituloFormulario: this._sanitizeString(data.tituloFormulario) || '',
            ubicacion:        this._sanitizeString(data.ubicacion)        || '',
            detalleFlyer:     this._sanitizeString(data.detalleFlyer)     || '',
            invitadosFlyer:   this._sanitizeString(data.invitadosFlyer)   || '',

            // Tiempos
            anio:    anio,
            cohorte: this._toNumberOrNull(data.cohorte) ?? 0,
            // null = sin itinerario (0 es el pre-itinerario)
            itinerario: this._normalizarItinerario(data.itinerario) ?? this._itinerarioDesdeEncuentros(fechasEncuentrosNormalizadas),
            idformato: this._toNumberOrNull(data.idformato) || 1,
            fechaInicioInscripcion: this._toDateOrNull(fechaInicioInscripcion),
            fechaFinInscripcion:  this._toDateOrNull(data.fechasEncuentros[0]),
            cantidadEncuentros: cantidadEncuentrosCalculada,
            cantidadHoras:      this._toNumberOrNull(data.cantidadHoras)      ?? 0,

            // Estado y cupos
            disponible: this._sanitizeString(data.disponible),
            cupo:       this._toNumberOrNull(data.cupo) ?? 0,
            certifica:  this._sanitizeString(data.certifica),
            alcance:    this._normalizeAlcance(data.alcance),

            // Enlace
            enlaceInscripcion: this._sanitizeString(data.enlaceInscripcion),

            // Relaciones
            cargoId,
            cursoBaseId,
            ciieId: ciieId,
            cargosInvitados: Array.isArray(data.cargosInvitados)
                ? data.cargosInvitados.map(id => this._sanitizeObjectId(id)).filter(Boolean)
                : [],

            // Meta
            estado:    'pendiente',
            creadoPor: this._sanitizeString(data.creadoPor) || this._sanitizeString(usuario?.email),

            // Calificaciones
            calificaciones: this._normalizeCalificaciones(data.calificaciones) ?? { estado: 'sin_cargar' },

            // Publicación Drupal
            publicacionDrupal: this._normalizePublicacionDrupal(
                data.publicacionDrupal,
                data.cantidadHoras 
            )
        };

        const cursoCreado = await cursoLocalRepo.post(documento);

        try {
            const fechasEncuentrosFinales = fechasEncuentrosNormalizadas.length > 0
                ? fechasEncuentrosNormalizadas
                : this._buildFechasEncuentrosDesdeInicio(this._toDateOrNull(data.fechaInicioCurso), cantidadEncuentrosCalculada);

            await this._crearEncuentrosIniciales(cursoCreado, fechasEncuentrosFinales, data);
            return cursoCreado;
        } catch (error) {
            try {
                await encuentroRepo.delPorCursoId(cursoCreado._id);
                await cursoLocalRepo.delPorId(cursoCreado._id);
            } catch (cleanupError) {
                console.error('Error en limpieza post-fallo de alta de encuentros:', cleanupError.message);
            }
            throw error;
        }
    }

    // ─── Publicar en sitio oficial ABC ───────────────────────────────────────
    // TODO: implementar en próximo paso
    // async publicarEnAbc(cursoLocalId) {
    //     const curso = await cursoLocalRepo.getPorId(cursoLocalId);
    //     await sesionService.asegurarSesion();
    //     const params = new URLSearchParams({
    //         id:           '0',
    //         idcurso:      curso.idCursoOriginal,
    //         quees:        'A',
    //         volver:       `ofertas.php?id=${curso.idCursoOriginal}&quees=M&qi=65`,
    //         anio:         curso.anio,
    //         inicioa:      formatDateTimeLocal(curso.fechaInicioInscripcion),
    //         fina:         formatDate(curso.fechaFinInscripcion),
    //         fechaini:     formatDate(curso.fechaInicioCurso),
    //         fechafin:     formatDate(curso.fechaFinCurso),
    //         disponible:   curso.disponible || 'S',
    //         cupo:         curso.cupo,
    //         idalcance:    curso.alcance,
    //         tituloform:   curso.tituloFormulario || '',
    //         nombrecapa:   curso.formadorAbc,
    //         iddispositivo: curso.idDispositivoAbc  // entero 1-9, pendiente mapear
    //     });
    //     const response = await axios.post(
    //         'https://formacionpermanente.abc.gob.ar/inscripcion/propuestas/actualiza.php',
    //         params.toString(),
    //         {
    //             headers: {
    //                 'Content-Type':    'application/x-www-form-urlencoded',
    //                 'Referer':         'https://formacionpermanente.abc.gob.ar/inscripcion/propuestas/nueva.php',
    //                 'X-Requested-With': 'XMLHttpRequest'
    //             }
    //         }
    //     );
    //     // Respuesta del ABC: "res~control~mensaje"
    //     const [res, , mensaje] = response.data.split('~');
    //     if (res !== '99') throw new Error(mensaje || 'Error al publicar en ABC');
    //     // Guardar idOfertaOficial que devuelve el ABC en `control`
    //     // await cursoLocalRepo.actualizarIdOficial(cursoLocalId, control);
    //     return response.data;
    // }

    // ─── Consultas ───────────────────────────────────────────────────────────
    async getPorCursoClaveCiieClave(cargoClave, ciieClave) {
        const cargo = await cargoService.getPorCargoClaveCiieId(cargoClave, ciieClave);
        const cursosLocales = await cursoLocalRepo.getPorCargoId(cargo._id);
        
        // Cargar encuentros para cada curso
        const cursosConEncuentros = await Promise.all(
            cursosLocales.map(async (curso) => {
                const encuentros = await encuentroRepo.getPorCursoId(curso._id);
                return {
                    ...curso,
                    encuentros: encuentros || []
                };
            })
        );
        
        return { cursosLocales: cursosConEncuentros, cargo };
    }

    async getCursosPorCiieId(ciieId) {
        const cursos = await cursoLocalRepo.getPorCiieId(ciieId);
        if (!cursos || cursos.length === 0) return [];

        const cursoIds = cursos.map(c => c._id);

        const [inscriptos, encuentros] = await Promise.all([
            inscriptoLocalRepo.getPorListaDeCursos(cursoIds),
            encuentroRepo.getPorCursoIds(cursoIds)
        ]);

        return cursos.map(curso => ({
            ...curso,
            cantidadInscriptos: inscriptos.filter(i =>
                i.cursoId.toString() === curso._id.toString()
            ).length,
            encuentros: encuentros
                .filter(e => String(e.cursoId) === String(curso._id))
                .sort((a, b) => a.numero - b.numero)
        }));
    }

    async getCursosPorCiieIdDrupal(ciieId) {
        const cursos = await cursoLocalRepo.getPorCiieId(ciieId);
        if (!cursos || cursos.length === 0) return [];

        const cursoIds = cursos.map(c => c._id);

        const [inscriptos, encuentros] = await Promise.all([
            inscriptoLocalRepo.getPorListaDeCursos(cursoIds),
            encuentroRepo.getPorCursoIds(cursoIds)
        ]);

        return cursos.map(curso => ({
            ...curso,
            cantidadInscriptos: inscriptos.filter(i =>
                i.cursoId.toString() === curso._id.toString()
            ).length,
            encuentros: encuentros
                .filter(e => String(e.cursoId) === String(curso._id))
                .sort((a, b) => a.numero - b.numero)
        }));
    }

    async getPorIdOfertaOficial(ofertaId) {
        const cursoLocal = await cursoLocalRepo.getPorIdOfertaOficial(ofertaId)
        const encuentros = await encuentroRepo.getPorCursoIds(cursoLocal._id);
        //console.log('encuentros: ', encuentros);
        //console.log('Curso local encontrado para idOfertaOficial', ofertaId, ':', cursoLocal);
        return { ...cursoLocal, encuentros };

    }

    async getPorCargoId(cargoId) {
        return await cursoLocalRepo.getPorCargoId(cargoId);
    }

    async getPorId(cursoLocalId) {
        const curso = await cursoLocalRepo.getPorId(cursoLocalId);
        if (!curso) return curso;
        const encuentros = await encuentroRepo.getPorCursoId(curso._id);
        return { ...curso, encuentros };
    }

    async getVariosPorIds(cursoLocalIds, ciieId) {
        const cursos = await cursoLocalRepo.getPorIdsYCiie(cursoLocalIds, ciieId);
        const orden = cursoLocalIds.map(id => String(id));
        const ordenados = cursos.slice().sort((a, b) => orden.indexOf(String(a._id)) - orden.indexOf(String(b._id)));

        const todosLosEncuentros = await encuentroRepo.getPorCursoIds(ordenados.map(c => c._id));
        return ordenados.map(curso => ({
            ...curso,
            encuentros: todosLosEncuentros
                .filter(e => String(e.cursoId) === String(curso._id))
                .sort((a, b) => a.numero - b.numero)
        }));
    }

    async getCursosPorDocente(usuarioId) {
        // Obtener los cargos (asignaciones) del docente
        const asignacionRepo = require('../repos/asignacionRepo');
        const asignaciones = await asignacionRepo.getByAgente(usuarioId);

        if (!asignaciones || asignaciones.length === 0) {
            return [];
        }

        // Obtener todos los cursos de todos sus cargos: tanto los propios (titular)
        // como aquellos donde el docente figura solo como formador invitado.
        const cargoIds = asignaciones.map(a => a.cargoId._id);
        const cargoIdsPropios = new Set(cargoIds.map(id => String(id)));
        const cursos = await cursoLocalRepo.getPorCargosIdsConInvitados(cargoIds);

        // Cargar encuentros para cada curso
        const cursosConEncuentros = await Promise.all(
            cursos.map(async (curso) => {
                const encuentros = await encuentroRepo.getPorCursoId(curso._id);
                const esTitular = cargoIdsPropios.has(String(curso.cargoId?._id || curso.cargoId));
                return {
                    ...curso,
                    encuentros: encuentros || [],
                    esInvitado: !esTitular
                };
            })
        );

        return cursosConEncuentros;
    }

    // ─── Estadísticas de cursos (inscriptos, asistencia por encuentro, aprobados) ──
    // ciieId: ve todos los cursos del CIIE. usuarioId: ve solo los propios + invitado.
    async getEstadisticasCursos({ ciieId, usuarioId, anio, itinerario }) {
        let cursosBase = [];

        if (ciieId) {
            cursosBase = await cursoLocalRepo.getPorCiieId(ciieId);
        } else if (usuarioId) {
            const asignacionRepo = require('../repos/asignacionRepo');
            const asignaciones = await asignacionRepo.getByAgente(usuarioId);
            const cargoIds = asignaciones.map(a => a.cargoId._id);
            cursosBase = cargoIds.length > 0
                ? await cursoLocalRepo.getPorCargosIdsConInvitados(cargoIds)
                : [];
        }

        // Itinerarios disponibles (pares año/itinerario únicos), ordenados del más
        // alto al más bajo, para poblar el selector y para elegir el default.
        const mapaItinerarios = new Map();
        for (const c of cursosBase) {
            const a = this._toNumberOrNull(c.anio);
            const it = this._toNumberOrNull(c.itinerario);
            if (a === null || it === null) continue;
            const clave = `${a}-${it}`;
            if (!mapaItinerarios.has(clave)) mapaItinerarios.set(clave, { anio: a, itinerario: it, cantidadCursos: 0 });
            mapaItinerarios.get(clave).cantidadCursos++;
        }
        const itinerarios = [...mapaItinerarios.values()]
            .map(i => ({ ...i, clave: `${i.anio}-${i.itinerario}`, etiqueta: `${i.anio} - ${i.itinerario}` }))
            .sort((a, b) => (b.anio - a.anio) || (b.itinerario - a.itinerario));

        let seleccion = null;
        const anioNum = this._toNumberOrNull(anio);
        const itinerarioNum = this._toNumberOrNull(itinerario);
        if (anioNum !== null && itinerarioNum !== null && itinerarios.some(i => i.anio === anioNum && i.itinerario === itinerarioNum)) {
            seleccion = { anio: anioNum, itinerario: itinerarioNum };
        } else if (itinerarios.length > 0) {
            seleccion = { anio: itinerarios[0].anio, itinerario: itinerarios[0].itinerario };
        }

        if (!seleccion) {
            return { itinerarios, seleccion: null, cursos: [] };
        }

        const cursosDelItinerario = cursosBase.filter(c => c.anio === seleccion.anio && c.itinerario === seleccion.itinerario);
        if (cursosDelItinerario.length === 0) {
            return { itinerarios, seleccion, cursos: [] };
        }

        const cursoIds = cursosDelItinerario.map(c => c._id);
        const [inscriptos, encuentros] = await Promise.all([
            inscriptoLocalRepo.getPorListaDeCursos(cursoIds),
            encuentroRepo.getPorCursoIds(cursoIds)
        ]);

        const cursosConStats = cursosDelItinerario.map(curso => {
            const inscriptosCurso = inscriptos.filter(i => String(i.cursoId) === String(curso._id));
            const encuentrosCurso = encuentros
                .filter(e => String(e.cursoId) === String(curso._id))
                .sort((a, b) => a.numero - b.numero);

            const cantidadInscriptos = inscriptosCurso.length;
            // El valor real guardado es 'Aprobó' (UI) o 'Aprobado' (enum del modelo)
            // según de dónde venga el dato: contemplamos ambos.
            const cantidadAprobados = inscriptosCurso.filter(i => /^aprob/i.test(i.calificacion || '')).length;
            const porcentajeAprobados = cantidadInscriptos > 0
                ? Math.round((cantidadAprobados / cantidadInscriptos) * 100)
                : null;

            // El porcentaje por encuentro es sobre el total de inscriptos (no solo
            // los ya marcados), para que un encuentro recién arrancado no aparezca
            // artificialmente alto. Si nadie fue marcado todavía, se distingue con
            // "sinMarcar" en vez de mostrar 0%.
            const asistenciaPorEncuentro = encuentrosCurso.map(enc => {
                let presentes = 0;
                let ausentes = 0;
                inscriptosCurso.forEach(insc => {
                    const registro = (insc.asistencia || []).find(a => String(a.encuentroId) === String(enc._id));
                    if (registro?.estado === 'Presente') presentes++;
                    else if (registro?.estado === 'Ausente') ausentes++;
                });
                const totalProcesados = presentes + ausentes;
                return {
                    numero: enc.numero,
                    presentes,
                    ausentes,
                    pendientes: cantidadInscriptos - totalProcesados,
                    sinMarcar: totalProcesados === 0,
                    porcentaje: cantidadInscriptos > 0 ? Math.round((presentes / cantidadInscriptos) * 100) : null
                };
            });

            const encuentrosMarcados = asistenciaPorEncuentro.filter(e => !e.sinMarcar);
            const asistenciaPromedio = encuentrosMarcados.length > 0
                ? Math.round(encuentrosMarcados.reduce((s, e) => s + e.porcentaje, 0) / encuentrosMarcados.length)
                : null;

            return {
                _id: curso._id,
                idOfertaOficial: curso.idOfertaOficial,
                nombrePropuesta: curso.nombrePropuesta,
                dispositivo: curso.dispositivo,
                estado: curso.estado,
                cierreAdministrativo: curso.cierreAdministrativo || null,
                formadorAbc: curso.formadorAbc,
                area: curso.cargoId?.areaId?.nombre || '',
                nivel: curso.cargoId?.areaId?.nivel || '',
                claveCargo: curso.cargoId?.clave || '',
                cantidadInscriptos,
                cantidadAprobados,
                porcentajeAprobados,
                asistenciaPorEncuentro,
                asistenciaPromedio
            };
        });

        cursosConStats.sort((a, b) => (a.nombrePropuesta || '').localeCompare(b.nombrePropuesta || '', 'es'));

        return { itinerarios, seleccion, cursos: cursosConStats };
    }

    async getTodos() {
        return await cursoLocalRepo.getTodos();
    }

    async getPendientesVinculacionPorCiie(ciieId) {
        const cursosLocales = await cursoLocalRepo.getPendientesVinculacionPorCiie(ciieId);
        return cursosLocales;
    }

    async getPendientesCalificacionesPorCiie(ciieId) {
        return await cursoLocalRepo.getPendientesCalificacionesPorCiie(ciieId);
    }

    async getCalificacionesPorCiie(ciieId) {
        const cursos = await cursoLocalRepo.getCalificacionesPorCiie(ciieId);
        if (!cursos || cursos.length === 0) return [];

        const cursoIds = cursos.map(c => c._id);
        const [inscriptos, encuentros] = await Promise.all([
            inscriptoLocalRepo.getPorListaDeCursos(cursoIds),
            encuentroRepo.getPorCursoIds(cursoIds)
        ]);

        // Orden de la lista: primero lo que hay que mandar a ABC, al final lo ya enviado.
        //   0 modificado después del envío (hay que reenviar)
        //   1 listo para enviar (todos calificados)
        //   2 falta calificar a alguien
        //   3 sin inscriptos (no hay nada que mandar)
        //   4 enviado
        // Dentro de cada grupo, año e itinerario de mayor a menor.
        const prioridadEnvio = (c) => {
            const estado = c.calificaciones?.estado;
            if (estado === 'enviado') return 4;
            if (estado === 'pendiente_envio' && c.calificaciones?.modificadoDespuesDelEnvio) return 0;
            if (c.cantidadInscriptos === 0) return 3;
            return c.cantidadSinCalificar > 0 ? 2 : 1;
        };
        const ordenar = (a, b) =>
            (prioridadEnvio(a) - prioridadEnvio(b))
            || ((Number(b.anio) || 0) - (Number(a.anio) || 0))
            || ((Number(b.itinerario) || 0) - (Number(a.itinerario) || 0));

        return cursos.map(curso => {
            const delCurso = inscriptos.filter(i => String(i.cursoId) === String(curso._id));
            const cantidadSinCalificar = delCurso.filter(i => {
                const calificacion = this._sanitizeString(i.calificacion);
                return !calificacion || calificacion === 'Sin Calificar';
            }).length;

            const encuentrosDelCurso = encuentros
                .filter(e => String(e.cursoId) === String(curso._id))
                .sort((a, b) => new Date(a.fecha) - new Date(b.fecha));

            // Aproximado a partir de la calificación local: en seminarios quién
            // certifica lo decide ABC, y puede no coincidir.
            const cantidadAprobados = delCurso.filter(i => ['Aprobó', 'Aprobado'].includes(i.calificacion)).length;
            const cantidadCertificadosImpresos = delCurso.filter(i => i.certificadoImpreso?.impreso).length;

            // Certificados a imprimir, según el tipo de curso:
            //  - Extensión: no se imprime (se combina con un seminario en el sitio oficial).
            //  - Seminario: solo los que ABC habilitó al combinar (certificacionSeminario).
            //  - Resto: los aprobados.
            const esSeminario = /^Seminario/i.test(this._sanitizeString(curso.dispositivo) || '');
            const certificadosNoAplica = this._esExtensionDispositivo(curso.dispositivo);
            const cantidadCertificadosHabilitados = esSeminario
                ? delCurso.filter(i => i.certificacionSeminario?.habilitado).length
                : cantidadAprobados;

            return {
                ...curso,
                encuentros: encuentrosDelCurso,
                cantidadInscriptos: delCurso.length,
                cantidadSinCalificar,
                cantidadAprobados,
                cantidadCertificadosImpresos,
                esSeminario,
                certificadosNoAplica,
                cantidadCertificadosHabilitados
            };
        }).sort(ordenar);
    }

    async getItinerariosDisponiblesPorCiie(ciieId) {
        const itinerarios = await cursoLocalRepo.getItinerariosDisponiblesPorCiie(ciieId);
        if (!Array.isArray(itinerarios)) return [];

        return itinerarios.map(item => {
            const anio = this._toNumberOrNull(item.anio);
            const itinerario = this._toNumberOrNull(item.itinerario);
            return {
                anio,
                itinerario,
                cantidadCursos: this._toNumberOrNull(item.cantidadCursos) || 0,
                clave: `${anio}-${itinerario}`,
                etiqueta: `${anio} - ${itinerario}`
            };
        }).filter(item => item.anio !== null && item.itinerario !== null);
    }

    async getItinerariosParaComunicado(ciieId) {
        const itinerarios = await cursoLocalRepo.getItinerariosParaComunicadoPorCiie(ciieId);
        if (!Array.isArray(itinerarios)) return [];

        return itinerarios.map(item => {
            const anio = this._toNumberOrNull(item.anio);
            const itinerario = this._toNumberOrNull(item.itinerario);
            return {
                anio,
                itinerario,
                cantidadCursos: this._toNumberOrNull(item.cantidadCursos) || 0,
                clave: `${anio}-${itinerario}`,
                etiqueta: `${anio} - ${itinerario}`
            };
        }).filter(item => item.anio !== null && item.itinerario !== null);
    }

    // ─── Impresión masiva por itinerario (registro de cursantes / listas para firmar) ──
    // Trae todos los cursos del itinerario con sus inscriptos y encuentros ya
    // resueltos, para armar un único documento imprimible con todos los cursos.
    async getCursosConInscriptosParaImpresion(ciieId, anio, itinerario) {
        const anioNum = this._toNumberOrNull(anio);
        const itinerarioNum = this._toNumberOrNull(itinerario);
        if (anioNum === null || itinerarioNum === null) {
            const err = new Error('Debes seleccionar un itinerario válido.');
            err.statusCode = 400;
            throw err;
        }

        const cursos = await cursoLocalRepo.getPorCiieAnioItinerarioParaComunicado(ciieId, anioNum, itinerarioNum);
        if (!cursos || cursos.length === 0) return [];

        const cursoIds = cursos.map(c => c._id);
        const [inscriptos, encuentros] = await Promise.all([
            inscriptoLocalRepo.getPorListaDeCursos(cursoIds),
            encuentroRepo.getPorCursoIds(cursoIds)
        ]);

        return cursos.map(curso => ({
            ...curso,
            inscriptosLocales: inscriptos
                .filter(i => String(i.cursoId) === String(curso._id))
                .sort((a, b) => (a.apellido || '').localeCompare(b.apellido || '', 'es')),
            encuentros: encuentros
                .filter(e => String(e.cursoId) === String(curso._id))
                .sort((a, b) => a.numero - b.numero)
        }));
    }

    // Cursos vinculados y con inscripción abierta ('disponible' = 'S') de un
    // itinerario, para elegir cuáles sincronizar con el sitio oficial.
    async getCursosDisponiblesParaSincronizar(ciieId, anio, itinerario) {
        const anioNum = this._toNumberOrNull(anio);
        const itinerarioNum = this._toNumberOrNull(itinerario);
        if (anioNum === null || itinerarioNum === null) {
            const err = new Error('Debes seleccionar un itinerario válido.');
            err.statusCode = 400;
            throw err;
        }

        const cursos = await cursoLocalRepo.getPorCiieAnioItinerario(ciieId, anioNum, itinerarioNum);
        return (cursos || []).filter(c => String(c.disponible || '').toUpperCase() === 'S');
    }

    async getPlanillaAprobadosPorItinerario(ciieId, anio, itinerario) {
        const anioNum = this._toNumberOrNull(anio);
        const itinerarioNum = this._toNumberOrNull(itinerario);

        if (anioNum === null || itinerarioNum === null) {
            const err = new Error('Debes seleccionar un itinerario valido.');
            err.statusCode = 400;
            throw err;
        }

        const cursos = await cursoLocalRepo.getPorCiieAnioItinerario(ciieId, anioNum, itinerarioNum);
        if (!cursos || cursos.length === 0) {
            return {
                cursos: [],
                aprobados: [],
                resumen: {
                    cantidadCursos: 0,
                    cantidadAprobados: 0
                }
            };
        }

        const cursosNoExtension = cursos.filter(curso => !this._esExtensionDispositivo(curso.dispositivo));
        const cursoIds = cursos.map(c => c._id);
        const inscriptos = await inscriptoLocalRepo.getPorListaDeCursos(cursoIds);
        const cursoPorId = new Map(cursos.map(c => [String(c._id), c]));
        const encuentros = await encuentroRepo.getPorCursoIds(cursoIds);

        const encuentrosPorCursoId = new Map();
        for (const encuentro of (encuentros || [])) {
            const key = String(encuentro.cursoId);
            if (!encuentrosPorCursoId.has(key)) encuentrosPorCursoId.set(key, []);
            encuentrosPorCursoId.get(key).push(encuentro);
        }

        const fechasPorCursoId = new Map();
        for (const curso of cursos) {
            const key = String(curso._id);
            const lista = (encuentrosPorCursoId.get(key) || [])
                .filter(e => e && e.fecha)
                .sort((a, b) => {
                    const na = this._toNumberOrNull(a.numero);
                    const nb = this._toNumberOrNull(b.numero);
                    if (na !== null && nb !== null && na !== nb) return na - nb;
                    return new Date(a.fecha) - new Date(b.fecha);
                });

            const inicioEncuentro = lista.length > 0 ? this._toDateOrNull(lista[0].fecha) : null;
            const finEncuentro = lista.length > 0 ? this._toDateOrNull(lista[lista.length - 1].fecha) : null;

            fechasPorCursoId.set(key, {
                fechaInicioCursada: inicioEncuentro || this._toDateOrNull(curso.fechaInicioCurso),
                fechaFinCursada: finEncuentro || this._toDateOrNull(curso.fechaFinCurso)
            });
        }

        const cursosExtensionIds = new Set(
            cursos
                .filter(curso => this._esExtensionDispositivo(curso.dispositivo))
                .map(curso => String(curso._id))
        );

        const extensionAprobadosPorPersona = new Map();
        for (const inscripto of inscriptos) {
            const cursoId = String(inscripto.cursoId);
            if (!this._esAprobado(inscripto.calificacion) || !cursosExtensionIds.has(cursoId)) continue;

            const personaKey = this._buildPersonaKey(inscripto);
            extensionAprobadosPorPersona.set(
                personaKey,
                (extensionAprobadosPorPersona.get(personaKey) || 0) + 1
            );
        }

        const aprobados = inscriptos
            .filter(i => this._esAprobado(i.calificacion))
            .filter(i => {
                const curso = cursoPorId.get(String(i.cursoId));
                return curso && !this._esExtensionDispositivo(curso.dispositivo);
            })
            .map(i => {
                const cursoId = String(i.cursoId);
                const curso = cursoPorId.get(cursoId) || {};
                const fechasCursada = fechasPorCursoId.get(cursoId) || {};
                const nombreCompleto = this._buildNombreCompleto(i);
                const area = curso?.cargoId?.areaId?.nombreCorto || 'Area no definida';
                const formadorPersona = curso?.cargoId?.ocupante?.usuarioId?.referenciaId;
                const formador = formadorPersona
                    ? `${formadorPersona.apellido || ''}, ${formadorPersona.nombre || ''}`.replace(/(^\s*,\s*)|(\s+,\s*$)/g, '').trim()
                    : (curso.formadorAbc || 'Sin formador');

                const personaKey = this._buildPersonaKey(i);
                const cantidadExtension = extensionAprobadosPorPersona.get(personaKey) || 0;
                const cursoNombre = this._sanitizeString(curso.nombrePropuesta) || 'Sin propuesta';
                const siglaDispositivo = this._siglaDispositivo(curso.dispositivo);

                return {
                    nombreCompleto,
                    extensionAprobados: cantidadExtension,
                    dni: this._sanitizeString(i.dni) || '',
                    curso: siglaDispositivo ? `${siglaDispositivo} - ${cursoNombre}` : cursoNombre,
                    area,
                    formador,
                    fechaInicioCursada: fechasCursada.fechaInicioCursada || null,
                    fechaFinCursada: fechasCursada.fechaFinCursada || null
                };
            })
            .sort((a, b) => {
                const porNombre = (a.nombreCompleto || '').localeCompare((b.nombreCompleto || ''), 'es');
                if (porNombre !== 0) return porNombre;
                return (a.curso || '').localeCompare((b.curso || ''), 'es');
            })
            .map((fila, index) => ({ ...fila, orden: index + 1 }));

        return {
            cursos: cursosNoExtension,
            aprobados,
            resumen: {
                cantidadCursos: cursosNoExtension.length,
                cantidadAprobados: aprobados.length
            }
        };
    }

    async getCursosParaComunicado(ciieId, anio, itinerario) {
        const anioNum = this._toNumberOrNull(anio);
        const itinerarioNum = this._toNumberOrNull(itinerario);

        if (anioNum === null || itinerarioNum === null) {
            const err = new Error('Debes seleccionar un itinerario valido.');
            err.statusCode = 400;
            throw err;
        }

        const [ciie, cursos] = await Promise.all([
            ciieService.getPorId(ciieId),
            cursoLocalRepo.getPorCiieAnioItinerarioParaComunicado(ciieId, anioNum, itinerarioNum)
        ]);

        if (!cursos || cursos.length === 0) {
            return { ciie, cursos: [] };
        }

        const cursoIds = cursos.map(c => c._id);
        const encuentros = await encuentroRepo.getPorCursoIds(cursoIds);

        const encuentrosPorCursoId = new Map();
        for (const encuentro of (encuentros || [])) {
            const key = String(encuentro.cursoId);
            if (!encuentrosPorCursoId.has(key)) encuentrosPorCursoId.set(key, []);
            encuentrosPorCursoId.get(key).push(encuentro);
        }

        const FORMATO_LABELS = { 1: 'Sin definir', 2: 'Presencial', 3: 'Virtual', 4: 'Virtual', 5: 'Bimodal' };

        const filas = cursos.map(curso => {
            const lista = (encuentrosPorCursoId.get(String(curso._id)) || [])
                .slice()
                .sort((a, b) => {
                    const na = this._toNumberOrNull(a.numero);
                    const nb = this._toNumberOrNull(b.numero);
                    if (na !== null && nb !== null && na !== nb) return na - nb;
                    return new Date(a.fecha) - new Date(b.fecha);
                });

            const TZ_ARG = 'America/Argentina/Buenos_Aires';

            const diasCursada = lista
                .filter(e => e && e.fecha)
                .map(e => {
                    const fechaObj = new Date(e.fecha);
                    const diaSemana = fechaObj.toLocaleDateString('es-AR', { weekday: 'short', timeZone: TZ_ARG }).replace(/\./g, '');
                    const dia = fechaObj.toLocaleDateString('es-AR', { day: '2-digit', timeZone: TZ_ARG });
                    const mes = fechaObj.toLocaleDateString('es-AR', { month: '2-digit', timeZone: TZ_ARG });
                    return `${diaSemana} ${dia}/${mes}`;
                });

            // El formulario de carga de cursos combina fecha + hora en un solo timestamp
            // (no usa Encuentro.horaInicio/horaFin, que quedan siempre vacíos). Si la hora
            // embebida es 00:00 se interpreta como "sin horario cargado" y se deja en blanco.
            const primerEncuentro = lista[0];
            let hora = '';
            if (primerEncuentro?.horaInicio) {
                hora = primerEncuentro.horaFin
                    ? `${primerEncuentro.horaInicio} a ${primerEncuentro.horaFin}`
                    : primerEncuentro.horaInicio;
            } else if (primerEncuentro?.fecha) {
                const horaTexto = new Date(primerEncuentro.fecha).toLocaleTimeString('es-AR', {
                    hour: '2-digit', minute: '2-digit', hour12: false, timeZone: TZ_ARG
                });
                if (horaTexto !== '00:00') hora = horaTexto;
            }

            const formadorPersona = curso?.cargoId?.ocupante?.usuarioId?.referenciaId;
            const formador = curso.formadorAbc
                || (formadorPersona ? `${formadorPersona.apellido || ''}, ${formadorPersona.nombre || ''}`.replace(/(^\s*,\s*)|(\s+,\s*$)/g, '').trim() : '');

            // publicacionDrupal.formatoDictado (ej: "Presencial (237)") está cargado con más
            // frecuencia que idformato; se usa como fuente principal y idformato de respaldo.
            const formatoDictado = this._sanitizeString(curso.publicacionDrupal?.formatoDictado);
            const formatoDesdeDrupal = formatoDictado ? formatoDictado.replace(/\s*\(\d+\)\s*$/, '').trim() : '';
            const formato = formatoDesdeDrupal || FORMATO_LABELS[String(curso.idformato)] || 'Sin definir';

            return {
                nivel: curso?.cargoId?.areaId?.nivel || '',
                area: curso?.cargoId?.areaId?.nombre || curso?.cargoId?.areaId?.nombreCorto || '',
                nombreCurso: this._sanitizeString(curso.nombrePropuesta) || 'Sin propuesta',
                dispositivo: curso.dispositivo || '',
                formador: formador || 'A designar',
                diasCursada,
                hora,
                formato,
                enlaceInscripcion: this._sanitizeString(curso.enlaceInscripcion)
            };
        });

        filas.sort((a, b) => {
            const porNivel = (a.nivel || '').localeCompare(b.nivel || '', 'es');
            if (porNivel !== 0) return porNivel;
            const porArea = (a.area || '').localeCompare(b.area || '', 'es');
            if (porArea !== 0) return porArea;
            return (a.nombreCurso || '').localeCompare(b.nombreCurso || '', 'es');
        });

        return { ciie, cursos: filas };
    }

    async buscarTrayectoriaCursantes(ciieId, filtros = {}) {
        const dni = this._sanitizeString(filtros.dni);
        const apellido = this._sanitizeString(filtros.apellido);
        const nombres = this._sanitizeString(filtros.nombres);

        const busqueda = { dni: dni || '', apellido: apellido || '', nombres: nombres || '' };

        if (!dni && !apellido && !nombres) {
            return { personas: [], busqueda };
        }

        const inscriptos = await inscriptoLocalRepo.buscarPorDniONombre({
            dni,
            apellido: apellido ? this._escapeRegExp(apellido) : undefined,
            nombres: nombres ? this._escapeRegExp(nombres) : undefined
        });

        if (inscriptos.length === 0) {
            return { personas: [], busqueda };
        }

        const cursoIds = [...new Set(inscriptos.map(i => String(i.cursoId)))];
        const cursos = await cursoLocalRepo.getPorIdsYCiie(cursoIds, ciieId);
        const cursoPorId = new Map(cursos.map(c => [String(c._id), c]));

        const inscriptosDelCiie = inscriptos.filter(i => cursoPorId.has(String(i.cursoId)));
        if (inscriptosDelCiie.length === 0) {
            return { personas: [], busqueda };
        }

        const encuentros = await encuentroRepo.getPorCursoIds(inscriptosDelCiie.map(i => i.cursoId));
        const encuentrosPorCursoId = new Map();
        for (const encuentro of (encuentros || [])) {
            const key = String(encuentro.cursoId);
            if (!encuentrosPorCursoId.has(key)) encuentrosPorCursoId.set(key, []);
            encuentrosPorCursoId.get(key).push(encuentro);
        }

        const personasPorClave = new Map();

        for (const inscripto of inscriptosDelCiie) {
            const curso = cursoPorId.get(String(inscripto.cursoId)) || {};
            const clave = this._buildPersonaKey(inscripto);

            if (!personasPorClave.has(clave)) {
                personasPorClave.set(clave, {
                    nombreCompleto: this._buildNombreCompleto(inscripto),
                    dni: this._sanitizeString(inscripto.dni) || '',
                    cuil: CuilHelper.formatear(this._sanitizeString(inscripto.cuil)) || '',
                    cursos: []
                });
            }

            const lista = (encuentrosPorCursoId.get(String(inscripto.cursoId)) || [])
                .filter(e => e && e.fecha)
                .sort((a, b) => new Date(a.fecha) - new Date(b.fecha));

            const fechaInicioCursada = lista.length > 0
                ? this._toDateOrNull(lista[0].fecha)
                : this._toDateOrNull(curso.fechaInicioCurso);
            const fechaFinCursada = lista.length > 0
                ? this._toDateOrNull(lista[lista.length - 1].fecha)
                : this._toDateOrNull(curso.fechaFinCurso);

            const area = curso?.cargoId?.areaId?.nombreCorto || '';
            const formadorPersona = curso?.cargoId?.ocupante?.usuarioId?.referenciaId;
            const formador = formadorPersona
                ? `${formadorPersona.apellido || ''}, ${formadorPersona.nombre || ''}`.replace(/(^\s*,\s*)|(\s+,\s*$)/g, '').trim()
                : (curso.formadorAbc || '');

            personasPorClave.get(clave).cursos.push({
                curso: this._sanitizeString(curso.nombrePropuesta) || 'Sin propuesta',
                anio: curso.anio ?? null,
                cohorte: curso.cohorte ?? null,
                itinerario: curso.itinerario ?? null,
                dispositivo: curso.dispositivo || '',
                area,
                formador,
                calificacion: this._normalizarResultado(inscripto.calificacion),
                fechaInicioCursada,
                fechaFinCursada
            });
        }

        const personas = Array.from(personasPorClave.values())
            .map(persona => ({
                ...persona,
                cursos: persona.cursos.sort((a, b) => {
                    const anioA = a.anio ?? 0;
                    const anioB = b.anio ?? 0;
                    if (anioA !== anioB) return anioB - anioA;
                    return (a.cohorte ?? 0) - (b.cohorte ?? 0);
                })
            }))
            .sort((a, b) => a.nombreCompleto.localeCompare(b.nombreCompleto, 'es'));

        return { personas, busqueda };
    }

    _escapeRegExp(value) {
        return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    _buildPersonaKey(inscripto = {}) {
        const dni = this._sanitizeString(inscripto.dni) || '';
        const apellido = this._sanitizeString(inscripto.apellido) || '';
        const nombres = this._sanitizeString(inscripto.nombres) || '';
        if (dni) return `dni:${dni.trim()}`;
        return `name:${apellido.trim().toLowerCase()}|${nombres.trim().toLowerCase()}`;
    }

    _esExtensionDispositivo(dispositivo) {
        const value = this._sanitizeString(dispositivo).toLowerCase();
        return value === 'extensión ciie' || value === 'extension ciie';
    }

    _siglaDispositivo(dispositivo) {
        const value = this._sanitizeString(dispositivo) || '';
        if (/^Taller en Servicio/i.test(value)) return 'TES';
        if (/^Taller Fuera de Servicio/i.test(value)) return 'TFS';
        if (/^Seminario/i.test(value)) return 'SEM';
        return '';
    }

    async getDetalleCalificacionesCurso(idOfertaOficial, usuario = {}) {
        const curso = await this._getCursoVinculadoDelCiiePorOferta(idOfertaOficial, usuario);
        const inscriptosLocales = await inscriptoLocalRepo.getPorCursoId(curso._id);
        return { curso, inscriptosLocales };
    }

    async getDocumentosCurso(idOfertaOficial, usuario = {}) {
        // Mismo armado que el lote (antes usaba una variable inexistente y fallaba siempre).
        const [documentos] = await this.getDocumentosCursosLote([idOfertaOficial], usuario);
        return documentos;
    }

    // Marca (impreso = true) o desmarca los certificados indicados.
    // items: [{ idOfertaOficial, dni }]. Solo cursos de la institución del usuario.
    async marcarCertificadosImpresos(items = [], impreso = true, usuario = {}) {
        if (!Array.isArray(items) || items.length === 0) {
            const err = new Error('No se indicaron certificados.');
            err.statusCode = 400;
            throw err;
        }
        const porOferta = new Map();
        items.forEach(({ idOfertaOficial, dni }) => {
            const oferta = this._sanitizeString(idOfertaOficial);
            const doc = String(dni || '').replace(/\D/g, '');
            if (!oferta || !doc) return;
            if (!porOferta.has(oferta)) porOferta.set(oferta, new Set());
            porOferta.get(oferta).add(doc);
        });

        let actualizados = 0;
        for (const [oferta, dnis] of porOferta) {
            const curso = await this._getCursoVinculadoDelCiiePorOferta(oferta, usuario);
            actualizados += await inscriptoLocalRepo.marcarCertificadoImpreso(
                curso._id, [...dnis], Boolean(impreso), this._sanitizeString(usuario?.email)
            );
        }
        return { actualizados, fecha: impreso ? new Date() : null };
    }

    async getDocumentosCursosLote(idOfertasOficiales = [], usuario = {}) {
        if (!Array.isArray(idOfertasOficiales) || idOfertasOficiales.length === 0) {
            const err = new Error('No se recibieron cursos para consultar documentos.');
            err.statusCode = 400;
            throw err;
        }

        const cursosDocumentos = []; // Cambiamos el nombre para mayor claridad

        for (const idOfertaOficial of idOfertasOficiales) {
            // 1. Datos que vienen del "vinculador" (probablemente scraping/api abc)
            const cursoAbc = await this._getCursoVinculadoDelCiiePorOferta(idOfertaOficial, usuario);
            
            // 2. Datos que vienen de TU base de datos (con el populate del cargo y persona)
            const cursoDb = await cursoLocalRepo.getPorIdOfertaOficial(idOfertaOficial);
            const ciie = await ciieService.getPorId(cursoDb.ciieId);
            //console.log('Curso local encontrado para idOfertaOficial', idOfertaOficial, ':', cursoDb);
            // 3. Inscriptos
            const inscriptosLocales = await inscriptoLocalRepo.getPorCursoId(cursoAbc._id);

            // IMPORTANTE: Aquí enviamos 'cursoDb' que es el que tiene el cargoId populado
            // Si _buildDocumentosCurso espera el curso, asegúrate de pasarle el de la DB
            cursosDocumentos.push(await this._buildDocumentosCurso(cursoAbc, inscriptosLocales, cursoDb, ciie));
        }

        return cursosDocumentos;
}

    // Impresión del acta (una por curso). Los certificados se marcan por inscripción
    // con marcarCertificadosImpresos; impresionDocumentos.certificadosImpresos ya no se usa.
    async marcarImpresionDocumentos(idOfertaOficial, tipo = 'acta', usuario = {}) {
        const curso = await this._getCursoVinculadoDelCiiePorOferta(idOfertaOficial, usuario);
        const tipoNormalizado = this._normalizeTipoDocumento(tipo);
        const dataImpresion = {
            'impresionDocumentos.actualizadoPor': this._sanitizeString(usuario?.email)
        };

        if (tipoNormalizado === 'acta' || tipoNormalizado === 'ambos') {
            dataImpresion['impresionDocumentos.actaImpresa'] = true;
            dataImpresion['impresionDocumentos.fechaActaImpresa'] = new Date();
        }

        return await cursoLocalRepo.actualizarImpresionDocumentos(curso._id, dataImpresion);
    }

    // ─── Cierre administrativo ──────────────────────────────────────────────
    // Certifica que ya se marcó asistencia (Presente/Ausente, sin pendientes)
    // y se cargaron todas las calificaciones (nadie en 'Sin Calificar').
    async getEstadoCierreAdministrativo(idOfertaOficial) {
        const curso = await cursoLocalRepo.getPorIdOfertaOficial(idOfertaOficial);
        if (!curso) {
            const err = new Error('Curso no encontrado.');
            err.statusCode = 404;
            throw err;
        }

        const [inscriptos, encuentros] = await Promise.all([
            inscriptoLocalRepo.getPorCursoId(curso._id),
            encuentroRepo.getPorCursoId(curso._id)
        ]);

        const motivos = [];

        if (!encuentros || encuentros.length === 0) {
            motivos.push('El curso todavía no tiene encuentros cargados.');
        }
        if (!inscriptos || inscriptos.length === 0) {
            motivos.push('El curso no tiene cursantes inscriptos.');
        }

        let asistenciasFaltantes = 0;
        let calificacionesFaltantes = 0;

        for (const insc of (inscriptos || [])) {
            for (const enc of (encuentros || [])) {
                const registro = (insc.asistencia || []).find(a => String(a.encuentroId) === String(enc._id));
                const estado = registro?.estado;
                if (estado !== 'Presente' && estado !== 'Ausente') asistenciasFaltantes++;
            }
            const calificacion = insc.calificacion || 'Sin Calificar';
            if (calificacion === 'Sin Calificar') calificacionesFaltantes++;
        }

        if (asistenciasFaltantes > 0) {
            motivos.push(`Faltan marcar ${asistenciasFaltantes} asistencia/s como Presente o Ausente.`);
        }
        if (calificacionesFaltantes > 0) {
            motivos.push(`Hay ${calificacionesFaltantes} cursante/s sin calificar.`);
        }

        return {
            cerrado: !!curso.cierreAdministrativo?.cerrado,
            fecha: curso.cierreAdministrativo?.fecha || null,
            cerradoPor: curso.cierreAdministrativo?.cerradoPor || null,
            puedeCerrarse: motivos.length === 0,
            motivos
        };
    }

    async cerrarCursoAdministrativamente(idOfertaOficial, usuarioEmail) {
        const curso = await cursoLocalRepo.getPorIdOfertaOficial(idOfertaOficial);
        if (!curso) {
            const err = new Error('Curso no encontrado.');
            err.statusCode = 404;
            throw err;
        }

        const estado = await this.getEstadoCierreAdministrativo(idOfertaOficial);
        if (!estado.puedeCerrarse) {
            const err = new Error('No se puede cerrar el curso: faltan datos por completar.');
            err.statusCode = 409;
            err.motivos = estado.motivos;
            throw err;
        }

        return await cursoLocalRepo.actualizarCierreAdministrativo(curso._id, {
            cerrado: true,
            fecha: new Date(),
            cerradoPor: this._sanitizeString(usuarioEmail)
        });
    }

    async reabrirCursoAdministrativamente(idOfertaOficial, usuarioEmail) {
        const curso = await cursoLocalRepo.getPorIdOfertaOficial(idOfertaOficial);
        if (!curso) {
            const err = new Error('Curso no encontrado.');
            err.statusCode = 404;
            throw err;
        }

        return await cursoLocalRepo.actualizarCierreAdministrativo(curso._id, {
            cerrado: false,
            fecha: new Date(),
            cerradoPor: this._sanitizeString(usuarioEmail)
        });
    }

    async actualizarCalificacionesYEnviarCurso(idOfertaOficial, calificaciones = [], usuario = {}, onProgreso) {
        const curso = await this._getCursoVinculadoDelCiiePorOferta(idOfertaOficial, usuario);

        if (!Array.isArray(calificaciones) || calificaciones.length === 0) {
            const err = new Error('No se recibieron calificaciones para guardar.');
            err.statusCode = 400;
            throw err;
        }

        await inscriptoLocalRepo.putCalificaciones(calificaciones);
        // Quien no llega al 80 % de asistencia y quedó "Sin Calificar" pasa a Ausente antes de
        // enviar a ABC; lo que eligió el CIIE no se pisa. (require diferido: asistenciaService requiere este servicio)
        await require('./asistenciaService').aplicarReglaPresentismo(curso, { forzar: true });

        const datosPendienteEnvio = {
            estado: 'pendiente_envio',
            enviadoPor: this._sanitizeString(usuario?.email)
        };
        await cursoLocalRepo.actualizarEstadoCalificaciones(curso._id, datosPendienteEnvio);

        const resultadoEnvio = await this._enviarCalificacionesCurso(curso, onProgreso);

        const datosEnviado = {
            estado: 'enviado',
            fechaEnvio: new Date(),
            enviadoPor: this._sanitizeString(usuario?.email)
        };
        const cursoActualizado = await cursoLocalRepo.actualizarEstadoCalificaciones(curso._id, datosEnviado);

        return {
            curso: cursoActualizado,
            enviados: resultadoEnvio.enviados
        };
    }

    // Un curso ya enviado no se reenvía desde la lista: vuelve a estar disponible cuando se
    // modifica alguna nota (queda 'pendiente_envio'). Para corregir y reenviar está la
    // pantalla de detalle del curso ("Guardar y enviar").
    _rechazarSiYaEnviado(curso) {
        if (curso?.calificaciones?.estado === 'enviado') {
            const err = new Error('Las calificaciones de este curso ya se enviaron y no se modificaron desde entonces.');
            err.statusCode = 409;
            throw err;
        }
    }

    async enviarCalificacionesCursoPorOferta(idOfertaOficial, usuario = {}, onProgreso) {
        const curso = await this._getCursoVinculadoDelCiiePorOferta(idOfertaOficial, usuario);
        this._rechazarSiYaEnviado(curso);
        const resultadoEnvio = await this._enviarCalificacionesCurso(curso, onProgreso);

        const cursoActualizado = await cursoLocalRepo.actualizarEstadoCalificaciones(curso._id, {
            estado: 'enviado',
            fechaEnvio: new Date(),
            enviadoPor: this._sanitizeString(usuario?.email)
        });

        return {
            curso: cursoActualizado,
            enviados: resultadoEnvio.enviados
        };
    }

    async enviarCalificacionesPendientesEnLote(idOfertasOficiales = [], usuario = {}) {
        if (!Array.isArray(idOfertasOficiales) || idOfertasOficiales.length === 0) {
            const err = new Error('No se recibieron cursos para enviar calificaciones.');
            err.statusCode = 400;
            throw err;
        }

        const resumen = {
            ok: 0,
            error: 0,
            detalles: []
        };

        for (const [indice, idOfertaOficial] of idOfertasOficiales.entries()) {
            // La misma pausa entre un curso y el siguiente del lote.
            if (indice > 0) {
                await new Promise(resolve => setTimeout(resolve, 500));
            }
            try {
                const curso = await this._getCursoVinculadoDelCiiePorOferta(idOfertaOficial, usuario);
                this._rechazarSiYaEnviado(curso);
                const resultadoEnvio = await this._enviarCalificacionesCurso(curso);

                await cursoLocalRepo.actualizarEstadoCalificaciones(curso._id, {
                    estado: 'enviado',
                    fechaEnvio: new Date(),
                    enviadoPor: this._sanitizeString(usuario?.email)
                });

                resumen.ok += 1;
                resumen.detalles.push({
                    idOfertaOficial: this._sanitizeString(curso.idOfertaOficial),
                    nombrePropuesta: curso.nombrePropuesta,
                    area: curso?.cargoId?.areaId?.nombre || 'Sin area',
                    enviados: resultadoEnvio.enviados,
                    success: true
                });
            } catch (error) {
                resumen.error += 1;
                resumen.detalles.push({
                    idOfertaOficial: String(idOfertaOficial),
                    success: false,
                    error: error.message
                });
            }
        }

        return resumen;
    }

    async getOfertasOficialesDisponibles() {
        const [cursosExternos, cursosLocales] = await Promise.all([
            cursoExternoService.listarCursos(),
            cursoLocalRepo.getTodos()
        ]);

        const idsVinculados = new Set(
            (cursosLocales || [])
                .map(c => this._sanitizeString(c.idOfertaOficial))
                .filter(Boolean)
        );

        return (cursosExternos || [])
            .filter(c => !idsVinculados.has(this._sanitizeString(c[0])))
            .map(c => ({
                idOfertaOficial: this._sanitizeString(c[0]),
                anio: this._toNumberOrNull(c[1]),
                fechaInicioInscripcion: this._sanitizeString(c[3]),
                fechaFinInscripcion: this._sanitizeString(c[4]),
                fechaInicioCurso: this._sanitizeString(c[5]),
                fechaFinCurso: this._sanitizeString(c[6]),
                cupo: this._toNumberOrNull(c[8]),
                nombrePropuesta: this._sanitizeString(c[9]),
                dispositivo: this._sanitizeString(c[10]),
                enlaceInscripcion: this._sanitizeString(c[12]),
                idCursoOriginal: this._sanitizeString(c[13]),
                formadorAbc: this._sanitizeString(c[17]),
                raw: c
            }));
    }

    async vincularCursoConSitioOficial(data = {}, usuario = {}) {
        const cursoLocalId = this._sanitizeObjectId(data.cursoLocalId);
        const idOfertaOficial = this._sanitizeString(data.idOfertaOficial);

        if (!cursoLocalId) {
            const err = new Error('El campo cursoLocalId es obligatorio.');
            err.statusCode = 400;
            throw err;
        }
        if (!idOfertaOficial) {
            const err = new Error('El campo idOfertaOficial es obligatorio.');
            err.statusCode = 400;
            throw err;
        }

        const [cursoLocal, ofertaYaVinculada] = await Promise.all([
            cursoLocalRepo.getPorId(cursoLocalId),
            cursoLocalRepo.getPorIdOfertaOficial(idOfertaOficial)
        ]);

        if (!cursoLocal) {
            const err = new Error('Curso local no encontrado.');
            err.statusCode = 404;
            throw err;
        }

        if (ofertaYaVinculada && String(ofertaYaVinculada._id) !== String(cursoLocalId)) {
            const err = new Error('Esa oferta oficial ya esta vinculada a otro curso local.');
            err.statusCode = 409;
            throw err;
        }

        const mismoCiie = String(cursoLocal.ciieId?._id || cursoLocal.ciieId) === String(usuario?._id);
        if (!mismoCiie) {
            const err = new Error('No tenes permisos para vincular este curso.');
            err.statusCode = 403;
            throw err;
        }

        const oferta = this._sanitizeOfertaRaw(data.ofertaRaw);

        const update = {
            idOfertaOficial,
            estado: 'vinculado',
            enlaceInscripcion: oferta.enlaceInscripcion || cursoLocal.enlaceInscripcion,
            idCursoOriginal: oferta.idCursoOriginal || cursoLocal.idCursoOriginal,
            idCiieOriginal: oferta.idCiieOriginal || cursoLocal.idCiieOriginal,
            nombrePropuesta: oferta.nombrePropuesta || cursoLocal.nombrePropuesta,
            dispositivo: oferta.dispositivo || cursoLocal.dispositivo,
            formadorAbc: oferta.formadorAbc || cursoLocal.formadorAbc,
            anio: oferta.anio ?? cursoLocal.anio,
            cupo: oferta.cupo ?? cursoLocal.cupo,
            fechaInicioInscripcion: oferta.fechaInicioInscripcion || cursoLocal.fechaInicioInscripcion,
            fechaFinInscripcion: oferta.fechaFinInscripcion || cursoLocal.fechaFinInscripcion,
            fechaInicioCurso: oferta.fechaInicioCurso || cursoLocal.fechaInicioCurso,
            fechaFinCurso: oferta.fechaFinCurso || cursoLocal.fechaFinCurso,
            // Itinerario definitivo elegido al vincular; si no viene, queda el que cargó el formador.
            itinerario: this._normalizarItinerario(data.itinerario) ?? cursoLocal.itinerario,
            creadoPor: this._sanitizeString(usuario?.email) || cursoLocal.creadoPor
        };

        return await cursoLocalRepo.vincularConOfertaOficial(cursoLocalId, update);
    }

    async crearYVincularCursoEnSitioOficial(data = {}, usuario = {}) {
        const cursoLocalId = this._sanitizeObjectId(data.cursoLocalId);
        if (!cursoLocalId) {
            const err = new Error('El campo cursoLocalId es obligatorio.');
            err.statusCode = 400;
            throw err;
        }

        const cursoLocal = await cursoLocalRepo.getPorId(cursoLocalId);
        const encuentros = [...(await encuentroRepo.getPorCursoId(cursoLocalId))]
            .sort((a, b) => new Date(a.fecha) - new Date(b.fecha));
        console.log('Curso local para crear oferta oficial:', cursoLocal);
        console.log('Encuentros del curso:', encuentros);

        if (!cursoLocal) {
            const err = new Error('Curso local no encontrado.');
            err.statusCode = 404;
            throw err;
        }

        const mismoCiie = String(cursoLocal.ciieId?._id || cursoLocal.ciieId) === String(usuario?.referenciaId);
        if (!mismoCiie) {
            const err = new Error('No tenes permisos para publicar este curso.');
            err.statusCode = 403;
            throw err;
        }

        if (this._sanitizeString(cursoLocal.idOfertaOficial)) {
            const err = new Error('El curso ya esta vinculado a una oferta oficial.');
            err.statusCode = 409;
            throw err;
        }

        const idCursoOriginal = this._sanitizeString(cursoLocal.idCursoOriginal);
        if (!idCursoOriginal) {
            const err = new Error('El curso no tiene idCursoOriginal para crear la oferta en ABC.');
            err.statusCode = 400;
            throw err;
        }

        // Itinerario definitivo elegido al abrir la inscripción. Se guarda antes del alta
        // porque viaja a ABC en el campo "numero" y después no se puede editar allá.
        const itinerarioElegido = this._normalizarItinerario(data.itinerario);
        if (itinerarioElegido !== null && itinerarioElegido !== cursoLocal.itinerario) {
            await cursoLocalRepo.actualizarPendiente(cursoLocalId, { itinerario: itinerarioElegido });
            cursoLocal.itinerario = itinerarioElegido;
        }

        await sesionService.asegurarSesion();
        await cursoExternoRepo.sincronizarFiltros();
        await cursoExternoRepo.prepararSesionParaAlta(idCursoOriginal);

        const idDispositivo = this._mapDispositivoAId(cursoLocal.dispositivo);
        if (idDispositivo === '0') {
            const err = new Error('No se pudo determinar el dispositivo oficial para publicar en ABC.');
            err.statusCode = 400;
            throw err;
        }

        // El "período de inscripción" que espera ABC es "ahora" hasta el último encuentro,
        // no lo que hayamos guardado en Mongo (ver mismo criterio en _editarOfertaEnAbc).
        const inicioInscripcion = new Date();
        const finInscripcion = encuentros[encuentros.length - 1]?.fecha;

        // Construir etiqueta de materia: cargo principal + cargos invitados
        let primaryCargoLabel = '';
        if (cursoLocal.cargoId) primaryCargoLabel = cursoLocal.cargoId.clave || cursoLocal.cargoId.areaId?.nombre || '';

        let invitadosLabels = [];
        if (Array.isArray(cursoLocal.cargosInvitados) && cursoLocal.cargosInvitados.length > 0) {
            try {
                const invitadosDocs = await Cargo.find({ _id: { $in: cursoLocal.cargosInvitados } }).populate('areaId').lean();
                invitadosLabels = invitadosDocs.map(ci => ci?.areaId?.nombre || ci?.clave || String(ci?._id)).filter(Boolean);
            } catch (err) {
                console.warn('No se pudieron poblar cargosInvitados:', err.message);
            }
        }
        const materiaField = [primaryCargoLabel].concat(invitadosLabels).filter(Boolean).join(', ');

        const hoy = this._toDateString(new Date());
        const { qi } = await sesionService.contexto();

        const payload = new URLSearchParams({
            id: '0',
            idcurso: idCursoOriginal,
            quees: 'A',
            volver: `ofertas.php?id=${idCursoOriginal}&quees=M&qi=${qi}`,
            anio: String(cursoLocal.anio || new Date().getFullYear()),
            inicioa: this._toDateTimeLocalString(inicioInscripcion), // fecha del momento en que se publica
            fina: this._toDateString(finInscripcion), // fecha del último encuentro del curso
            fechaini: this._toDateString(encuentros[0]?.fecha), // esta fecha coincide con la del primer encuentro del curso
            fechafin: this._toDateString(encuentros[encuentros.length - 1]?.fecha), // esta fecha coincide con la del último encuentro del curso. si es un solo encuentro, va a ser la misma que fechaInicioCurso
            disponible: this._sanitizeString(cursoLocal.disponible) || 'S', // al principio siempre disponible, luego se puede actualizar desde el localRepo para que se oculte en el sitio oficial
            cupo: String(Math.round(cursoLocal.cupo * 1.15) || 35),
            iddispositivo: idDispositivo, // acá va el valor del select
            idalcance: String(this._normalizeAlcance(cursoLocal.alcance)), // acá va el valor del select
            tituloform: this._sanitizeString(cursoLocal.tituloFormulario) || '', //
            numero: String(cursoLocal.itinerario || 0), //aca va el número del itinerario
            idformato: String(cursoLocal.idformato || '1'), // Formato de dictado mapeado (1=Sin definir, 2=Presencial, 3=Sincrónico Virtual, 5=Combinado)
            nombrecapa: this._sanitizeString(cursoLocal.formadorAbc) || '', // acá va el nombre del formador que figura en el curso local, si no tiene se puede dejar vacío o poner "A designar"

            // Campos para completar el formulario Drupal del sitio oficial
            'title[0][value]': this._sanitizeString(cursoLocal.tituloFormulario) || this._sanitizeString(cursoLocal.nombrePropuesta) || '',
            'field_fecha_inscripcion[0][value][date]': hoy,
            'field_fecha_inicio[0][value][date]': this._toDateString(encuentros[0]?.fecha) || '',
            'field_formato_de_dictado[0][target_id]': 'Presencial (237)',
            'field_nivel[0][value]': cursoLocal.publicacionDrupal?.nivel || '',
            'field_materia[0][value]': materiaField || '',
            'field_puntaje_que_otorga_la_prop[0][value]': cursoLocal.publicacionDrupal?.puntaje ? String(cursoLocal.publicacionDrupal.puntaje) : '',
            'field_duracion_de_la_propuesta_f[0][value]': cursoLocal.publicacionDrupal?.duracion || '',
            'field_dias_y_hor[0][value]': cursoLocal.publicacionDrupal?.diasHorarios || '',
            'field_sede[0][value]': cursoLocal.publicacionDrupal?.sede || '',
            'field_vacantes[0][value]': cursoLocal.cupo ? String(cursoLocal.cupo) : '',
            'field_formadora_formador[0][value]': this._sanitizeString(cursoLocal.formadorAbc) || '',
            'field_organiza[0][value]': cursoLocal.publicacionDrupal?.organiza || '',
            'field_formulario_de_inscripcion[0][subform][field_url_limitado][0][uri]': cursoLocal.publicacionDrupal?.enlaceInscripcion || cursoLocal.enlaceInscripcion || '',
            'field_formulario_de_inscripcion[0][subform][field_titulo_del_enlace][0][value]': 'Formulario de Inscripción'
        });

        let response = await cursoExternoRepo.crearOfertaOficial(payload);
        let parsedResponse = this._parseAbcActionResponse(response?.data);

        if (parsedResponse.tipo === 'login') {
            await sesionService.asegurarSesion(true);
            await cursoExternoRepo.sincronizarFiltros();
            await cursoExternoRepo.prepararSesionParaAlta(idCursoOriginal);
            response = await cursoExternoRepo.crearOfertaOficial(payload);
            parsedResponse = this._parseAbcActionResponse(response?.data);
        }

        const { res, control, mensaje } = parsedResponse;

        if (res !== '99') {
            const err = new Error(mensaje || 'ABC no permitio crear la oferta oficial.');
            err.statusCode = 502;
            throw err;
        }

        // ABC no devuelve el id de la oferta creada: es la de id más alto del curso base.
        // Las lista de la más vieja a la más nueva, así que hay que pedirlas todas
        // (con solo las primeras 5, un curso base con más ofertas se vinculaba a una vieja).
        const ofertasResponse = await cursoExternoRepo.getOfertasDelCursoActivo();
        const todasLasOfertas = ofertasResponse?.data?.aaData || [];
        // Si la respuesta de ABC trae el id (segundo campo), se usa ese.
        const ofertaCreada = todasLasOfertas.find(o => String(o[0]) === this._sanitizeString(control))
            || todasLasOfertas.reduce((max, o) => (!max || parseInt(o[0]) > parseInt(max[0]) ? o : max), null);

        const yaVinculada = ofertaCreada && await cursoLocalRepo.getPorIdOfertaOficial(String(ofertaCreada[0]));
        if (!ofertaCreada || yaVinculada) {
            const err = new Error(
                'La oferta se creó en ABC, pero no se pudo identificar cuál es '
                + (ofertaCreada ? `(la más nueva, ${ofertaCreada[0]}, ya pertenece a otro curso). ` : '. ')
                + 'Vinculala a mano desde "Vincular con oferta existente" para no duplicarla.'
            );
            err.statusCode = 502;
            throw err;
        }

        const verificacion = await ofertaAbcService.verificar(
            String(ofertaCreada[0]),
            ofertaAbcService.esperadoDesdePayload(payload)
        );

        const cursoActualizado = await cursoLocalRepo.vincularConOfertaOficial(cursoLocalId, {
            idOfertaOficial:        ofertaCreada[0],
            enlaceInscripcion:      ofertaCreada[11],
            fechaInicioInscripcion: this._parseFechaAbc(ofertaCreada[3]),
            fechaFinInscripcion:    this._parseFechaAbc(ofertaCreada[4]),
            ...this._fechasInscripcionGuardadas(verificacion),
            disponible:             ofertaCreada[7],
            estado:                 'vinculado',
            creadoPor:              this._sanitizeString(usuario?.email) || cursoLocal.creadoPor
        });

        return {
            curso: cursoActualizado,
            abc: {
                res,
                idOfertaOficial: this._sanitizeString(String(ofertaCreada[0])),
                mensaje: this._sanitizeString(mensaje)
            },
            verificacionAbc: this._resumenVerificacion(verificacion)
        };
    }

    // ─── Obtener un curso por ID ────────────────────────────────────────────────
    async getCursoById(cursoId) {
        const sanitizedId = this._sanitizeObjectId(cursoId);
        if (!sanitizedId) {
            const err = new Error('ID de curso inválido.');
            err.statusCode = 400;
            throw err;
        }

        const curso = await cursoLocalRepo.getPorId(sanitizedId);
        if (!curso) {
            const err = new Error('Curso no encontrado.');
            err.statusCode = 404;
            throw err;
        }

        // Cargar encuentros relacionados
        const encuentros = await encuentroRepo.getPorCursoId(sanitizedId);
        
        // Hacer populate del cargo para obtener clave y ciieId
        const cursoPopulado = await CursoLocal.findById(sanitizedId)
            .populate({
                path: 'cargoId',
                populate: {
                    path: 'ciieId',
                    select: 'clave nombre'
                }
            })
            .lean();
        
        return {
            ...cursoPopulado,
            encuentros: encuentros || []
        };
    }

    async getCursoByIdEdit(cursoId) {
        const sanitizedId = this._sanitizeObjectId(cursoId);
        if (!sanitizedId) {
            const err = new Error('ID de curso inválido.');
            err.statusCode = 400;
            throw err;
        }

        const curso = await cursoLocalRepo.getPorId(sanitizedId);
        if (!curso) {
            const err = new Error('Curso no encontrado.');
            err.statusCode = 404;
            throw err;
        }

        // Cargar encuentros relacionados
        const encuentros = await encuentroRepo.getPorCursoId(sanitizedId);
        
          
        return {
            ...curso,
            encuentros: encuentros || []
        };
    }
    // ─── Editar curso pendiente (por ID) ────────────────────────────────────────
async editarCursoPorId(cursoId, data = {}, usuario = {}) {
    const cursoLocalId = this._sanitizeObjectId(cursoId);
    if (!cursoLocalId) {
        const err = new Error('ID de curso inválido.');
        err.statusCode = 400;
        throw err;
    }

    const cursoLocal = await cursoLocalRepo.getPorId(cursoLocalId);
    if (!cursoLocal) {
        const err = new Error('Curso local no encontrado.');
        err.statusCode = 404;
        throw err;
    }

    if (!(await this._puedeEditarCurso(cursoLocal, usuario))) {
        const err = new Error('No tenes permisos para editar este curso.');
        err.statusCode = 403;
        throw err;
    }

    // Solo viene si en el formulario se tocó el período de inscripción.
    const periodoInscripcion = this._normalizarPeriodoInscripcion(data.periodoInscripcion);

    let fechasNormalizadas = null;
    if (Array.isArray(data.fechasEncuentros) && data.fechasEncuentros.length > 0) {
        fechasNormalizadas = this._normalizeFechasEncuentros(data.fechasEncuentros);
    }

    const dispositivoNuevo = this._sanitizeString(data.dispositivo) || cursoLocal.dispositivo;
    // Vale el año que vino (puede ser elegido a mano); si no vino, el del primer encuentro.
    const anioNuevo = this._toNumberOrNull(data.anio) ?? this._anioDesdeEncuentros(fechasNormalizadas) ?? cursoLocal.anio;
    // El itinerario solo cambia si viene uno válido; cambiar dispositivo o año no lo recalcula.
    const itinerarioFinal = this._normalizarItinerario(data.itinerario) ?? cursoLocal.itinerario;

    const update = {
        dispositivo:        dispositivoNuevo,
        formadorAbc:        this._sanitizeString(data.formadorAbc) || cursoLocal.formadorAbc,
        // Si vienen vacíos es que se borraron: se guardan como '' (no se ignoran).
        tituloFormulario:   data.tituloFormulario === undefined ? undefined : (this._sanitizeString(data.tituloFormulario) || ''),
        ubicacion:          data.ubicacion === undefined ? undefined : (this._sanitizeString(data.ubicacion) || ''),
        detalleFlyer:       data.detalleFlyer === undefined ? undefined : (this._sanitizeString(data.detalleFlyer) || ''),
        invitadosFlyer:     data.invitadosFlyer === undefined ? undefined : (this._sanitizeString(data.invitadosFlyer) || ''),
        anio:               anioNuevo,
        itinerario:         itinerarioFinal,
        idformato:          this._toNumberOrNull(data.idformato) ?? cursoLocal.idformato,
        cupo:               this._toNumberOrNull(data.cupo) ?? cursoLocal.cupo,
        alcance:            this._toNumberOrNull(data.alcance) ?? cursoLocal.alcance,
        cantidadHoras:      this._toNumberOrNull(data.cantidadHoras),
        cantidadEncuentros: fechasNormalizadas?.length || cursoLocal.cantidadEncuentros,
        publicacionDrupal: {
            ...cursoLocal.publicacionDrupal,
            nivel:        this._sanitizeString(data.drupalNivel      || data.publicacionDrupal?.nivel),
            sede:         this._sanitizeString(data.drupalSede       || data.publicacionDrupal?.sede),
            organiza:     this._sanitizeString(data.drupalOrganiza   || data.publicacionDrupal?.organiza),
            puntaje:      this._toNumberOrNull(data.drupalPuntaje    || data.publicacionDrupal?.puntaje),
            diasHorarios: this._sanitizeString(data.drupalDiaDictado || data.publicacionDrupal?.diasHorarios)
        }
    };

    Object.keys(update).forEach(key => {
        if (update[key] === undefined) delete update[key];
    });

    const estaVinculado = Boolean(this._sanitizeString(cursoLocal.idOfertaOficial));

    // Docente editando un curso ya publicado: los cambios quedan como propuesta,
    // no se aplican hasta que el CIIE los apruebe.
    if (estaVinculado && usuario?.tipoModel === 'Persona') {
        const cursoConPropuesta = await cursoLocalRepo.actualizarPendiente(cursoLocalId, {
            estado: 'modificacion_pendiente',
            propuestaEdicion: {
                update,
                fechasEncuentros: fechasNormalizadas,
                periodoInscripcion,
                propuestoPor: this._sanitizeString(usuario?.email) || cursoLocal.creadoPor,
                propuestoEn: new Date()
            }
        });
        return { ...cursoConPropuesta, pendienteDeAprobacion: true };
    }

    if (fechasNormalizadas) {
        await encuentroRepo.delPorCursoId(cursoLocalId);
        for (let i = 0; i < fechasNormalizadas.length; i++) {
            await encuentroRepo.post({
                cursoId: cursoLocalId,
                numero: i + 1,
                fecha: fechasNormalizadas[i]
            });
        }
    }

    if (estaVinculado) {
        // CIIE editando un curso ya publicado: refleja el cambio en ABC también.
        const cursoMerged = { ...cursoLocal, ...update };
        const encuentrosBase = fechasNormalizadas
            ? fechasNormalizadas.map(fecha => ({ fecha }))
            : await encuentroRepo.getPorCursoId(cursoLocalId);
        const encuentrosOrdenados = [...encuentrosBase].sort((a, b) => new Date(a.fecha) - new Date(b.fecha));

        let resultadoAbc;
        try {
            resultadoAbc = await this._editarOfertaEnAbc(cursoLocal, cursoMerged, encuentrosOrdenados, periodoInscripcion);
        } catch (errorAbc) {
            // No perdemos el cambio local aunque ABC lo rechace: lo guardamos igual
            // y lo dejamos marcado para reintentar la sincronización con ABC después,
            // en vez de descartar la edición entera por un error del lado de ABC.
            const cursoConError = await cursoLocalRepo.actualizarPendiente(cursoLocalId, {
                ...update,
                estado: 'modificacion_pendiente',
                propuestaEdicion: {
                    update,
                    fechasEncuentros: fechasNormalizadas,
                    periodoInscripcion,
                    propuestoPor: this._sanitizeString(usuario?.email) || cursoLocal.creadoPor,
                    propuestoEn: new Date()
                }
            });
            return {
                ...cursoConError,
                errorAbc: errorAbc.message || 'No se pudo actualizar la oferta en el sitio oficial.'
            };
        }

        const cursoGuardado = await cursoLocalRepo.actualizarPendiente(cursoLocalId, {
            ...update,
            ...this._fechasInscripcionGuardadas(resultadoAbc.verificacion, periodoInscripcion),
            estado: 'vinculado',
            propuestaEdicion: null
        });
        return { ...cursoGuardado, verificacionAbc: this._resumenVerificacion(resultadoAbc.verificacion) };
    }

    return await cursoLocalRepo.actualizarPendiente(cursoLocalId, update);
}

// Aplica una propuesta de edición de un/a docente: la manda a ABC y recién si
// eso funciona la guarda local. Solo puede aprobarla el CIIE dueño del curso.
async aprobarCambiosPendientes(cursoLocalId, usuario = {}) {
    const cursoId = this._sanitizeObjectId(cursoLocalId);
    if (!cursoId) {
        const err = new Error('ID de curso inválido.');
        err.statusCode = 400;
        throw err;
    }

    const cursoLocal = await cursoLocalRepo.getPorId(cursoId);
    if (!cursoLocal) {
        const err = new Error('Curso local no encontrado.');
        err.statusCode = 404;
        throw err;
    }

    const mismoCiie = String(cursoLocal.ciieId || '') === String(usuario?.referenciaId || '');
    if (!mismoCiie) {
        const err = new Error('No tenes permisos para aprobar cambios de este curso.');
        err.statusCode = 403;
        throw err;
    }

    const propuesta = cursoLocal.propuestaEdicion;
    if (!propuesta || !propuesta.update) {
        const err = new Error('Este curso no tiene cambios pendientes de aprobación.');
        err.statusCode = 400;
        throw err;
    }

    const cursoMerged = { ...cursoLocal, ...propuesta.update };
    const encuentrosBase = (propuesta.fechasEncuentros && propuesta.fechasEncuentros.length > 0)
        ? propuesta.fechasEncuentros.map(fecha => ({ fecha }))
        : await encuentroRepo.getPorCursoId(cursoId);
    const encuentrosOrdenados = [...encuentrosBase].sort((a, b) => new Date(a.fecha) - new Date(b.fecha));

    const periodoInscripcion = propuesta.periodoInscripcion || null;
    const resultadoAbc = await this._editarOfertaEnAbc(cursoLocal, cursoMerged, encuentrosOrdenados, periodoInscripcion);

    if (propuesta.fechasEncuentros && propuesta.fechasEncuentros.length > 0) {
        await encuentroRepo.delPorCursoId(cursoId);
        for (let i = 0; i < propuesta.fechasEncuentros.length; i += 1) {
            await encuentroRepo.post({ cursoId, numero: i + 1, fecha: propuesta.fechasEncuentros[i] });
        }
    }

    const cursoGuardado = await cursoLocalRepo.actualizarPendiente(cursoId, {
        ...propuesta.update,
        ...this._fechasInscripcionGuardadas(resultadoAbc.verificacion, periodoInscripcion),
        estado: 'vinculado',
        propuestaEdicion: null
    });
    return { ...cursoGuardado, verificacionAbc: this._resumenVerificacion(resultadoAbc.verificacion) };
}

// Descarta una propuesta de edición de un/a docente sin aplicar ningún cambio.
async rechazarCambiosPendientes(cursoLocalId, usuario = {}) {
    const cursoId = this._sanitizeObjectId(cursoLocalId);
    if (!cursoId) {
        const err = new Error('ID de curso inválido.');
        err.statusCode = 400;
        throw err;
    }

    const cursoLocal = await cursoLocalRepo.getPorId(cursoId);
    if (!cursoLocal) {
        const err = new Error('Curso local no encontrado.');
        err.statusCode = 404;
        throw err;
    }

    const mismoCiie = String(cursoLocal.ciieId || '') === String(usuario?.referenciaId || '');
    if (!mismoCiie) {
        const err = new Error('No tenes permisos para rechazar cambios de este curso.');
        err.statusCode = 403;
        throw err;
    }

    if (!cursoLocal.propuestaEdicion) {
        const err = new Error('Este curso no tiene cambios pendientes de aprobación.');
        err.statusCode = 400;
        throw err;
    }

    return await cursoLocalRepo.actualizarPendiente(cursoId, {
        estado: 'vinculado',
        propuestaEdicion: null
    });
}

    async editarCursoPendiente(data = {}, usuario = {}) {
        console.log('entró a editarCursoPendiente')
        const cursoLocalId = this._sanitizeObjectId(data.cursoLocalId);
        if (!cursoLocalId) {
            const err = new Error('El campo cursoLocalId es obligatorio.');
            err.statusCode = 400;
            throw err;
        }

        const cursoLocal = await cursoLocalRepo.getPorId(cursoLocalId);
        if (!cursoLocal) {
            const err = new Error('Curso local no encontrado.');
            err.statusCode = 404;
            throw err;
        }

        const mismoCiie = String(cursoLocal.ciieId || '') === String(usuario?.referenciaId || '');
        if (!mismoCiie) {
            const err = new Error('No tenes permisos para editar este curso.');
            err.statusCode = 403;
            throw err;
        }

        const dispositivoNuevo = this._sanitizeString(data.dispositivo) || cursoLocal.dispositivo;
        const anioNuevo = this._toNumberOrNull(data.anio) ?? cursoLocal.anio;
        // El itinerario solo cambia si viene uno válido; cambiar dispositivo o año no lo recalcula.
        const itinerarioFinal = this._normalizarItinerario(data.itinerario) ?? cursoLocal.itinerario;

        const update = {
            dispositivo: dispositivoNuevo,
            formadorAbc: this._sanitizeString(data.formadorAbc),
            // Vacío = se borró: se guarda '' en vez de ignorarlo.
            tituloFormulario: data.tituloFormulario === undefined ? undefined : (this._sanitizeString(data.tituloFormulario) || ''),
            anio: anioNuevo,
            cohorte: this._toNumberOrNull(data.cohorte),
            itinerario: itinerarioFinal,
            fechaInicioInscripcion: this._toDateOrNull(data.fechaInicioInscripcion),
            fechaFinInscripcion: this._toDateOrNull(data.fechaFinInscripcion),
            disponible: this._sanitizeString(data.disponible),
            cupo: this._toNumberOrNull(data.cupo),
            alcance: this._toNumberOrNull(data.alcance),
            certifica: this._sanitizeString(data.certifica),
            enlaceInscripcion: this._sanitizeString(data.enlaceInscripcion),
            creadoPor: this._sanitizeString(usuario?.email) || cursoLocal.creadoPor
        };

        if (update.alcance !== null && update.alcance !== undefined) {
            update.alcance = this._normalizeAlcance(update.alcance);
        }

        // Si vienen fechas de encuentros nuevas, las reemplaza (ordenadas y sin duplicados)
        let encuentrosNuevos = null;
        if (Array.isArray(data.fechasEncuentros) && data.fechasEncuentros.length > 0) {
            encuentrosNuevos = this._normalizeFechasEncuentros(data.fechasEncuentros);
            update.cantidadEncuentros = encuentrosNuevos.length;
            if (this._toNumberOrNull(data.anio) === null) {
                update.anio = this._anioDesdeEncuentros(encuentrosNuevos) ?? update.anio;
            }
        }

        Object.keys(update).forEach((key) => {
            if (update[key] === undefined) delete update[key];
        });

        if (Object.keys(update).length === 0 && !encuentrosNuevos) {
            const err = new Error('No hay campos validos para actualizar.');
            err.statusCode = 400;
            throw err;
        }

        // Si el curso ya está vinculado a ABC, hay que reflejar el cambio allá antes de guardarlo local
        if (this._sanitizeString(cursoLocal.idOfertaOficial)) {
            const cursoMerged = { ...cursoLocal, ...update };
            const encuentrosActuales = encuentrosNuevos
                ? encuentrosNuevos.map(fecha => ({ fecha }))
                : await encuentroRepo.getPorCursoId(cursoLocalId);
            const encuentrosOrdenados = [...encuentrosActuales].sort((a, b) => new Date(a.fecha) - new Date(b.fecha));

            // El período de inscripción de este formulario no se manda a ABC (puede venir
            // con lo viejo de Mongo); al final Mongo se alinea con lo que quedó en ABC.
            const resultadoAbc = await this._editarOfertaEnAbc(cursoLocal, cursoMerged, encuentrosOrdenados);

            if (encuentrosNuevos) {
                await encuentroRepo.delPorCursoId(cursoLocalId);
                for (let i = 0; i < encuentrosNuevos.length; i += 1) {
                    await encuentroRepo.post({ cursoId: cursoLocalId, numero: i + 1, fecha: encuentrosNuevos[i] });
                }
            }

            const cursoGuardado = await cursoLocalRepo.actualizarPendiente(cursoLocalId, {
                ...update,
                ...this._fechasInscripcionGuardadas(resultadoAbc.verificacion),
                estado: 'vinculado',
                datosPrevios: null
            });
            return { ...cursoGuardado, verificacionAbc: this._resumenVerificacion(resultadoAbc.verificacion) };
        }

        if (encuentrosNuevos) {
            await encuentroRepo.delPorCursoId(cursoLocalId);
            for (let i = 0; i < encuentrosNuevos.length; i += 1) {
                await encuentroRepo.post({ cursoId: cursoLocalId, numero: i + 1, fecha: encuentrosNuevos[i] });
            }
        }

        return await cursoLocalRepo.actualizarPendiente(cursoLocalId, update);
    }

    // Envía a ABC los cambios de una oferta ya publicada (quees=M contra actualiza.php)
    // y después relee la oferta para verificar que quedó lo que se mandó.
    // cursoOriginal: documento tal cual está hoy en la base (para leer el cupo vigente).
    // cursoMerged: cursoOriginal + los cambios pedidos (para armar el payload a ABC).
    // periodo: { inicio, fin } si se pidió cambiar el período de inscripción; si no,
    //          se reenvía el que ABC tiene hoy.
    async _editarOfertaEnAbc(cursoOriginal, cursoMerged, encuentrosOrdenados, periodo = null) {
        const idOfertaOficial = this._sanitizeString(cursoOriginal.idOfertaOficial);
        const idCursoOriginal = this._sanitizeString(cursoOriginal.idCursoOriginal);
        if (!idCursoOriginal) {
            const err = new Error('El curso no tiene idCursoOriginal para editar la oferta en ABC.');
            err.statusCode = 400;
            throw err;
        }

        const idDispositivo = this._mapDispositivoAId(cursoMerged.dispositivo);
        if (idDispositivo === '0') {
            const err = new Error('No se pudo determinar el dispositivo oficial para editar en ABC.');
            err.statusCode = 400;
            throw err;
        }

        if (!Array.isArray(encuentrosOrdenados) || encuentrosOrdenados.length === 0) {
            const err = new Error('El curso no tiene encuentros para editar la oferta en ABC.');
            err.statusCode = 400;
            throw err;
        }

        // leerOferta deja la sesión de ABC parada en el formulario de esta oferta
        // (am.php), que es lo que actualiza.php necesita para aceptar la edición.
        let ofertaActual;
        try {
            ofertaActual = await ofertaAbcService.leerOferta(idOfertaOficial);
        } catch (e) {
            // Sin la oferta actual no se puede editar sin riesgo: antes se mandaba "ahora"
            // como inicio de inscripción y se pisaba lo publicado sin avisar.
            const err = new Error(`No se pudo leer la oferta actual en ABC (${e.message}). No se envió ningún cambio.`);
            err.statusCode = 502;
            throw err;
        }

        // Si no se pidió cambiar el período de inscripción se reenvía tal cual lo tiene
        // ABC hoy (puede diferir de Mongo: se pudo tocar a mano en ABC).
        const inicioa = periodo?.inicio || ofertaActual.inicioa;
        const fina = periodo?.fin || ofertaActual.fina;

        // El campo cupo es de solo lectura en el formulario de edición de ABC:
        // el cambio real se aplica con "aumentar" (delta +/-) sobre el cupo vigente.
        // Se manda el cupo que tiene ABC (como hace el navegador), no el de Mongo:
        // al publicar se le suma un 15%, así que no coinciden.
        const cupoAnterior = this._toNumberOrNull(cursoOriginal.cupo) ?? 0;
        const cupoNuevo = this._toNumberOrNull(cursoMerged.cupo) ?? cupoAnterior;
        const aumentar = cupoNuevo - cupoAnterior;
        const cupoAbc = this._toNumberOrNull(ofertaActual.cupo) ?? cupoAnterior;

        const { qi } = await sesionService.contexto();
        const payload = new URLSearchParams({
            id: idOfertaOficial,
            idcurso: idCursoOriginal,
            quees: 'M',
            volver: `misofertas.php?qi=${qi}`,
            anio: String(cursoMerged.anio || new Date().getFullYear()),
            inicioa,
            fina,
            fechaini: this._toDateString(encuentrosOrdenados[0]?.fecha),
            fechafin: this._toDateString(encuentrosOrdenados[encuentrosOrdenados.length - 1]?.fecha),
            disponible: this._sanitizeString(cursoMerged.disponible) || 'S',
            cupo: String(cupoAbc),
            aumentar: String(aumentar),
            iddispositivo: idDispositivo,
            idalcance: String(this._normalizeAlcance(cursoMerged.alcance)),
            idformato: String(cursoMerged.idformato || '1'),
            tituloform: this._sanitizeString(cursoMerged.tituloFormulario) || '',
            nombrecapa: this._sanitizeString(cursoMerged.formadorAbc) || '',
            enviar: 'Guardar'
        });

        let response = await cursoExternoRepo.editarOfertaOficial(payload, idOfertaOficial);
        let parsedResponse = this._parseAbcActionResponse(response?.data);

        if (parsedResponse.tipo === 'login') {
            await sesionService.asegurarSesion(true);
            await cursoExternoRepo.sincronizarFiltros();
            await cursoExternoRepo.prepararSesionParaEdicion(idOfertaOficial);
            response = await cursoExternoRepo.editarOfertaOficial(payload, idOfertaOficial);
            parsedResponse = this._parseAbcActionResponse(response?.data);
        }

        const { res, mensaje } = parsedResponse;
        if (res !== '99') {
            const err = new Error(mensaje || 'ABC no permitio editar la oferta oficial.');
            err.statusCode = 502;
            throw err;
        }

        const verificacion = await ofertaAbcService.verificar(
            idOfertaOficial,
            ofertaAbcService.esperadoDesdePayload(payload, { cupo: String(cupoAbc + aumentar) })
        );
        return { ...parsedResponse, verificacion };
    }

    async deleteCurso(cursoLocalId, usuario = {}) {
        const cursoId = this._sanitizeObjectId(cursoLocalId);
        if (!cursoId) {
            const err = new Error('El campo cursoLocalId es obligatorio.');
            err.statusCode = 400;
            throw err;
        }

        const curso = await cursoLocalRepo.getPorId(cursoId);
        if (!curso) {
            const err = new Error('Curso local no encontrado.');
            err.statusCode = 404;
            throw err;
        }

        // Verificar permisos según tipo de usuario
        let tienePermiso = false;
        
        if (usuario?.tipoModel === 'Ciie') {
            // Usuario de institución (CIIE)
            tienePermiso = String(curso.ciieId || '') === String(usuario?.referenciaId || '');
        } else if (usuario?.tipoModel === 'Persona') {
            // Usuario docente: debe tener el cargo del curso
            const asignacionRepo = require('../repos/asignacionRepo');
            const asignaciones = await asignacionRepo.getByAgente(usuario?._id);
            const cargoIds = asignaciones.map(a => String(a.cargoId._id));
            tienePermiso = cargoIds.includes(String(curso.cargoId?._id || curso.cargoId || ''));
        }

        if (!tienePermiso) {
            const err = new Error('No tenes permisos para eliminar este curso.');
            err.statusCode = 403;
            throw err;
        }

        // Si el curso está vinculado
        if (this._sanitizeString(curso.idOfertaOficial)) {
            const inscriptos = await inscriptoLocalRepo.getPorCursoId(cursoId);
            if (inscriptos && inscriptos.length > 0) {
                const err = new Error(`No se puede eliminar: hay ${inscriptos.length} inscriptos. El sistema no permite eliminar cursos con inscriptos del sitio oficial.`);
                err.statusCode = 409;
                throw err;
            }

            // Para usuarios CIIE, eliminar físicamente
            if (usuario?.tipoModel === 'Ciie') {
                try {
                    // 1. Eliminar encuentros asociados
                    await encuentroRepo.delPorCursoId(cursoId);

                    // 2. Eliminar el curso
                    await cursoLocalRepo.delPorId(cursoId);

                    return { success: true, message: 'Curso y sus encuentros eliminados correctamente.' };
                } catch (error) {
                    console.error('Error al eliminar curso:', error.message);
                    throw error;
                }
            } else {
                // Para usuarios Persona, cambiar a estado dormido
                const update = {
                    estado: 'dormido',
                    itinerario: null, // 0 ya no significa "sin itinerario": es el pre-itinerario de febrero
                    datosPrevios: {
                        estado: curso.estado,
                        itinerario: curso.itinerario,
                        dispositivo: curso.dispositivo,
                        formadorAbc: curso.formadorAbc
                    }
                };
                return await cursoLocalRepo.actualizarPendiente(cursoId, update);
            }
        }

        // Si es pendiente (sin vincular), eliminar físicamente con cascada
        try {
            // 1. Eliminar encuentros asociados
            await encuentroRepo.delPorCursoId(cursoId);

            // 2. Eliminar el curso
            await cursoLocalRepo.delPorId(cursoId);

            return { success: true, message: 'Curso y sus encuentros eliminados correctamente.' };
        } catch (error) {
            console.error('Error al eliminar curso:', error.message);
            throw error;
        }
    }

    // ─── Helpers privados ────────────────────────────────────────────────────
    _parseFechaAbc(fechaStr) {
        if (!fechaStr || fechaStr === '0' || typeof fechaStr !== 'string') return null;
        const [fecha] = fechaStr.split(' ');
        const [dia, mes, anio] = fecha.split('-');
        return new Date(anio, mes - 1, dia);
    }

    async _getCursoVinculadoDelCiie(cursoLocalId, usuario = {}) {
        const cursoId = this._sanitizeObjectId(cursoLocalId);
        if (!cursoId) {
            const err = new Error('El campo cursoLocalId es obligatorio.');
            err.statusCode = 400;
            throw err;
        }

        const curso = await cursoLocalRepo.getPorId(cursoId);
        if (!curso) {
            const err = new Error('Curso local no encontrado.');
            err.statusCode = 404;
            throw err;
        }

        const mismoCiie = String(curso.ciieId?._id || curso.ciieId) === String(usuario?.referenciaId);
        if (!mismoCiie) {
            const err = new Error('No tenes permisos para gestionar este curso.');
            err.statusCode = 403;
            throw err;
        }

        if (this._sanitizeString(curso.estado) !== 'vinculado') {
            const err = new Error('Solo se pueden enviar calificaciones de cursos vinculados.');
            err.statusCode = 409;
            throw err;
        }

        if (!this._sanitizeString(curso.idOfertaOficial) || !this._sanitizeString(curso.idCursoOriginal)) {
            const err = new Error('El curso no tiene los datos oficiales necesarios para enviar calificaciones.');
            err.statusCode = 409;
            throw err;
        }

        return curso;
    }

    async _getCursoVinculadoDelCiiePorOferta(idOfertaOficial, usuario = {}) {
        const oferta = this._sanitizeString(idOfertaOficial);
        if (!oferta) {
            const err = new Error('El idOfertaOficial es obligatorio.');
            err.statusCode = 400;
            throw err;
        }

        const curso = await cursoLocalRepo.getPorIdOfertaOficial(oferta);
        if (!curso) {
            const err = new Error('Curso local no encontrado para la oferta oficial.');
            err.statusCode = 404;
            throw err;
        }

        const mismoCiie = String(curso.ciieId?._id || curso.ciieId) === String(usuario?.referenciaId);
        if (!mismoCiie) {
            const err = new Error('No tenes permisos para gestionar este curso.');
            err.statusCode = 403;
            throw err;
        }

        if (this._sanitizeString(curso.estado) !== 'vinculado') {
            const err = new Error('Solo se pueden gestionar documentos y calificaciones de cursos vinculados.');
            err.statusCode = 409;
            throw err;
        }

        if (!this._sanitizeString(curso.idOfertaOficial) || !this._sanitizeString(curso.idCursoOriginal)) {
            const err = new Error('El curso no tiene los datos oficiales necesarios para continuar.');
            err.statusCode = 409;
            throw err;
        }

        return curso;
    }

    // onProgreso({ actual, total }) se llama antes de empezar (actual = 0) y después de cada nota enviada.
    async _enviarCalificacionesCurso(curso, onProgreso = () => {}) {
        const inscriptos = await inscriptoLocalRepo.getPorCursoId(curso._id);
        if (!inscriptos || inscriptos.length === 0) {
            const err = new Error('El curso no tiene inscriptos locales para enviar.');
            err.statusCode = 400;
            throw err;
        }

        const pendientes = inscriptos.filter(i => this._sanitizeString(i.calificacion) && i.calificacion !== 'Sin Calificar');
        if (pendientes.length === 0) {
            const err = new Error('No hay calificaciones cargadas para enviar a ABC.');
            err.statusCode = 400;
            throw err;
        }

        const sinCalificar = inscriptos.filter(i => !this._sanitizeString(i.calificacion) || i.calificacion === 'Sin Calificar');
        if (sinCalificar.length > 0) {
            const err = new Error('Hay inscriptos sin calificar. Completá las calificaciones antes de enviar.');
            err.statusCode = 400;
            throw err;
        }

        onProgreso({ actual: 0, total: pendientes.length });

        for (let i = 0; i < pendientes.length; i += 1) {
            const inscripto = pendientes[i];
            const nota = this._mapCalificacionAbc(inscripto.calificacion);
            try {
                await inscriptoExternoService.cambiarNota(
                    this._sanitizeString(inscripto.idInscripcionOficial),
                    nota,
                    this._sanitizeString(curso.idCursoOriginal)
                );
            } catch (error) {
                const err = new Error(`Se enviaron ${i} de ${pendientes.length} notas; falló la siguiente: ${error.message}`);
                err.statusCode = error.statusCode || 502;
                err.enviados = i;
                err.total = pendientes.length;
                throw err;
            }
            onProgreso({ actual: i + 1, total: pendientes.length });
            // Pausa entre notas para no mandarle al sitio oficial una ráfaga de POST seguidos.
            if (i < pendientes.length - 1) {
                await new Promise(resolve => setTimeout(resolve, 500));
            }
        }

        return { enviados: pendientes.length };
    }

    async _buildDocumentosCurso(curso, inscriptosLocales = [], cursoLocal, ciie) {
        const esSeminario = /^Seminario/i.test(this._sanitizeString(curso.dispositivo) || '');
        const externos = await certificadoExternoService.obtenerCertificado(curso.idOfertaOficial, {
            esSeminario,
            idCursoOriginal: curso.idCursoOriginal
        });
        const metadatos = externos?.parsed?.metadatos || {};
        const propuesta = externos?.parsed?.propuesta || this._sanitizeString(curso.nombrePropuesta);
        // Extraemos los datos del formador de TU base de datos (cursoLocal)
        const persona = cursoLocal?.cargoId?.ocupante?.usuarioId?.referenciaId;
        const nombreCompletoLocal = persona ? `${persona.apellido}, ${persona.nombre}` : null;
        // Extraemos la clave del cargo (ej: 'artm-1') y el nombre del área
        const claveCargo = cursoLocal?.cargoId?.clave || 'Sin clave';
        const nombreArea = cursoLocal?.cargoId?.areaId?.nombre || 'Área no definida';
        const cohorte = cursoLocal?.cohorte || ''

        // El modelo CursoLocal no guarda fechaInicioCurso/fechaFinCurso: esos datos
        // salen del encabezado del acta oficial (PDF), que ya viene parseado.
        const encabezadoActa = externos?.parsed?.acta?.encabezado || {};
        const fechaInicioCurso = this._parseFechaAbc(encabezadoActa.fechaInicio) || this._toDateOrNull(curso.fechaInicioCurso);
        const fechaFinCurso = this._parseFechaAbc(encabezadoActa.fechaFinalizacion) || this._toDateOrNull(curso.fechaFinCurso);

        // Los certificados se basan en lo que efectivamente aprueba/emite el sitio
        // oficial (PDF), no en la calificación cargada localmente. Esto es clave
        // para seminarios, donde "quién está en condiciones" lo decide el cruce
        // con combinaciones.php y puede no coincidir con la calificación local.
        // Cada certificado se cruza por DNI con su inscripción local, que es donde
        // se guarda si ya se imprimió. Sin inscripción local no se puede marcar.
        const inscriptoPorDni = new Map(inscriptosLocales.map(i => [String(i.dni || '').replace(/\D/g, ''), i]));
        const certificados = (externos?.parsed?.certificados || [])
            .map(c => {
                const dni = this._sanitizeString(c.dni);
                const inscripto = inscriptoPorDni.get(String(dni || '').replace(/\D/g, ''));
                return {
                    nombreCompleto: this._capitalizarNombrePropio(this._sanitizeString(c.nombreCompleto) || ''),
                    dni,
                    calificacion: 'Aprobado',
                    tieneInscripcion: Boolean(inscripto),
                    impreso: Boolean(inscripto?.certificadoImpreso?.impreso),
                    fechaImpresion: inscripto?.certificadoImpreso?.fecha || null,
                    vecesImpreso: inscripto?.certificadoImpreso?.veces || 0
                };
            });

        const acta = inscriptosLocales
            .map(i => ({
                nombreCompleto: this._buildNombreCompleto(i),
                dni: this._sanitizeString(i.dni),
                calificacion: this._normalizarResultado(i.calificacion),
                idInscripcionOficial: this._sanitizeString(i.idInscripcionOficial)
            }))
            .sort((a, b) => (a.nombreCompleto || '').localeCompare((b.nombreCompleto || ''), 'es'))
            .map((fila, index) => ({ ...fila, orden: index + 1 }));

        return {
            curso: {
                _id: curso._id,
                idOfertaOficial: curso.idOfertaOficial,
                idCursoOriginal: curso.idCursoOriginal,
                nombrePropuesta: curso.nombrePropuesta,
                anio: curso.anio,
                itinerario: curso.itinerario,
                cohorte: cohorte || curso.cohorte,
                fechaInicioCurso,
                fechaFinCurso,
                dispositivo: curso.dispositivo,
                siglaDispositivo: this._siglaDispositivo(curso.dispositivo),
                formadorAbc: nombreCompletoLocal || curso.formadorAbc,
                firmaFormadorUrl: urlFirmaFormador(persona),
                firmaFormadorEstilo: estiloFirmaFormador(persona),
                claveCargo: claveCargo, // <--- NUEVA PROPIEDAD
                areaNombre: nombreArea,  // <--- NUEVA PROPIEDAD
                impresionDocumentos: curso.impresionDocumentos || {},
                certificadosImpresos: certificados.filter(c => c.impreso).length,
                certificadosTotal: certificados.length
            },
            administrativos: {
                resolucion: metadatos.resolucion,
                proyecto: metadatos.proyecto,
                dictamen: metadatos.dictamen,
                puntaje: metadatos.puntaje,
                horas: metadatos.horas,
                cursoClave: cursoLocal.cargoId.clave,
                propuesta
            },
            institucion:{
                distrito: ciie.distrito,
                localidad: ciie.localidad
            },
            certificados,
            acta
        };
    }

    // Valor que se envía a ABC. Los valores viejos que ABC no tiene se traducen.
    _mapCalificacionAbc(calificacion) {
        const value = this._sanitizeString(calificacion);
        if (!value) return '';
        return CALIFICACIONES_VIEJAS[value] || value;
    }

_capitalizarNombrePropio(str = '') {
    return str
        .toLowerCase()
        .replace(/(?:^|[\s,\-])(\S)/g, (match, letra) => 
            match.replace(letra, letra.toUpperCase())
        );
}

_buildNombreCompleto(inscripto = {}) {
    const apellido = this._capitalizarNombrePropio(this._sanitizeString(inscripto.apellido) || '');
    const nombres  = this._capitalizarNombrePropio(this._sanitizeString(inscripto.nombres)  || '');
    return `${apellido}, ${nombres}`.replace(/(^\s*,\s*)|(\s+,\s*$)/g, '').trim();
}

    _normalizarCalificacionClave(calificacion) {
        return (this._sanitizeString(calificacion) || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase();
    }

    // Aprob\u00f3 (o el valor viejo "Aprobado"). "Asisti\u00f3" NO es aprobado, en ning\u00fan dispositivo:
    // la calificaci\u00f3n la decide el formador y el sistema no la reinterpreta.
    _esAprobado(calificacion) {
        return ['aprobado', 'aprobo'].includes(this._normalizarCalificacionClave(calificacion));
    }

    _normalizarResultado(calificacion) {
        const value = this._sanitizeString(calificacion);
        if (!value) return 'Sin Calificar';

        const normalizado = value
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase();

        const mapa = {
            aprobado: 'Aprobado',
            aprobo: 'Aprobado',
            desaprobado: 'Desaprobado',
            desaprobo: 'Desaprobado',
            ausente: 'Ausente'
            // "Asistió" no se traduce: no es lo mismo que aprobado y se muestra tal cual.
        };

        return mapa[normalizado] || value;
    }

    _normalizeTipoDocumento(tipo) {
        const value = (this._sanitizeString(tipo) || 'ambos').toLowerCase();
        if (value === 'certificados' || value === 'acta' || value === 'ambos') {
            return value;
        }
        const err = new Error('Tipo de documento invalido.');
        err.statusCode = 400;
        throw err;
    }

    _sanitizeString(value) {
        if (value === null || value === undefined) return undefined;
        const out = String(value).trim();
        return out === '' ? undefined : out;
    }

    _toNumberOrNull(value) {
        if (value === null || value === undefined || value === '') return null;
        const n = Number(value);
        return Number.isFinite(n) ? n : null;
    }

    _toDateOrNull(value) {
        if (!value) return null;
        const d = new Date(value);
        return Number.isNaN(d.getTime()) ? null : d;
    }

    _sanitizeObjectId(value) {
        const s = this._sanitizeString(value);
        return s || undefined;
    }

    _normalizeAlcance(value) {
        const n = this._toNumberOrNull(value);
        return n === 2 ? 2 : 1;
    }

    _normalizeCalificaciones(value) {
        if (!value || typeof value !== 'object') return undefined;
        const estadosValidos = ['sin_cargar', 'pendiente_envio', 'enviado'];
        const estado = this._sanitizeString(value.estado) || 'sin_cargar';
        const cal = {
            estado: estadosValidos.includes(estado) ? estado : 'sin_cargar'
        };
        const fechaEnvio = this._toDateOrNull(value.fechaEnvio);
        const enviadoPor = this._sanitizeString(value.enviadoPor);
        if (fechaEnvio) cal.fechaEnvio = fechaEnvio;
        if (enviadoPor) cal.enviadoPor = enviadoPor;
        return cal;
    }

    _normalizePublicacionDrupal(value, cantidadHoras, horaDictado) {
        if (!value || typeof value !== 'object') return undefined;

        const formatosValidos = ['Asincrónico (239)', 'Presencial (237)', 'Sincrónico (238)', 'Virtual (236)'];
        const formatoDictado  = this._sanitizeString(value.formatoDictado);

        // Armamos diasHorarios combinando día + hora + duración
        // Ej: "Martes, 14:00 hs. (4 hs. por encuentro)"
        const dia   = this._sanitizeString(value.diasHorarios);
        const horas = this._toNumberOrNull(cantidadHoras);
        let diasHorarios;
        if (dia) {
            diasHorarios = dia;
            if (horas) diasHorarios += ` (${horas} hs. por encuentro)`;
        }

        const publicacion = {
            nodeId:         this._sanitizeString(value.nodeId),
            nivel:          this._sanitizeString(value.nivel),
            materia:        this._sanitizeString(value.materia),
            modalidad:      this._sanitizeString(value.modalidad),
            formatoDictado: formatosValidos.includes(formatoDictado) ? formatoDictado : undefined,
            puntaje:        this._toNumberOrNull(value.puntaje),
            duracion:       this._sanitizeString(value.duracion),
            diasHorarios,
            sede:           this._sanitizeString(value.sede),
            organiza:       this._sanitizeString(value.organiza),
            distrito:       this._sanitizeString(value.distrito),
            publicado:      Boolean(value.publicado)
        };

        const tieneDatos = Object.keys(publicacion).some(k => {
            if (k === 'publicado') return publicacion[k] === true;
            return publicacion[k] !== undefined && publicacion[k] !== null;
        });

        return tieneDatos ? publicacion : undefined;
    }

    _normalizeFechasEncuentros(value) {
        if (!Array.isArray(value)) return [];

        const fechas = value
            .map(v => this._toDateOrNull(v))
            .filter(Boolean)
            .sort((a, b) => a - b);

        // Guarda contra fechas corruptas por un tipeo cortado a medias en el input
        // (ej: año "0026" en vez de "2026"), que si se guardan explotan recién al
        // publicar/editar en ABC con un error mucho más difícil de diagnosticar.
        const anioActual = new Date().getFullYear();
        const fechaInvalida = fechas.find(f => f.getFullYear() < anioActual - 1 || f.getFullYear() > anioActual + 5);
        if (fechaInvalida) {
            const err = new Error(`Fecha de encuentro inválida (año ${fechaInvalida.getFullYear()}): revisá que se haya tipeado bien.`);
            err.statusCode = 400;
            throw err;
        }

        const fechasUnicas = new Set(fechas.map(f => f.toISOString().split('T')[0]));
        if (fechasUnicas.size !== fechas.length) {
            const err = new Error('No se pueden repetir fechas de encuentros.');
            err.statusCode = 400;
            throw err;
        }

        return fechas;
    }

    _buildFechasEncuentrosDesdeInicio(fechaInicioCurso, cantidadEncuentros) {
        const inicio = this._toDateOrNull(fechaInicioCurso);
        const cantidad = this._toNumberOrNull(cantidadEncuentros) ?? 0;
        if (!inicio || cantidad < 1) return [];

        const fechas = [];
        for (let i = 0; i < cantidad; i += 1) {
            const d = new Date(inicio);
            d.setDate(d.getDate() + (i * 7));
            d.setUTCHours(0, 0, 0, 0);
            fechas.push(d);
        }
        return fechas;
    }

    _mapFormatoDictadoAModalidad(formatoDictado) {
        const value = this._sanitizeString(formatoDictado) || '';
        if (value.includes('Presencial')) return 'Presencial';
        if (value.includes('Virtual')) return 'Virtual';
        if (value.includes('Asincrónico')) return 'Virtual';
        if (value.includes('Sincrónico')) return 'Virtual';
        return 'Presencial';
    }

    async _crearEncuentrosIniciales(cursoCreado, fechasEncuentros, data = {}) {
        if (!cursoCreado?._id) {
            const err = new Error('No se pudo determinar el curso para crear encuentros.');
            err.statusCode = 500;
            throw err;
        }

        if (!Array.isArray(fechasEncuentros) || fechasEncuentros.length === 0) {
            const err = new Error('Debes ingresar al menos una fecha de encuentro.');
            err.statusCode = 400;
            throw err;
        }

        const modalidad = this._mapFormatoDictadoAModalidad(data?.publicacionDrupal?.formatoDictado);

        for (let i = 0; i < fechasEncuentros.length; i += 1) {
            await encuentroRepo.post({
                cursoId: cursoCreado._id,
                numero: i + 1,
                fecha: fechasEncuentros[i],
                modalidad
            });
        }
    }

    _sanitizeOfertaRaw(value) {
        if (!Array.isArray(value)) return {};
        return {
            anio: this._toNumberOrNull(value[1]),
            fechaInicioInscripcion: this._parseFechaAbc(value[3]),
            fechaFinInscripcion: this._parseFechaAbc(value[4]),
            fechaInicioCurso: this._parseFechaAbc(value[5]),
            fechaFinCurso: this._parseFechaAbc(value[6]),
            cupo: this._toNumberOrNull(value[8]),
            nombrePropuesta: this._sanitizeString(value[9]),
            dispositivo: this._sanitizeString(value[10]),
            enlaceInscripcion: this._sanitizeString(value[12]),
            idCursoOriginal: this._sanitizeString(value[13]),
            formadorAbc: this._sanitizeString(value[17])
        };
    }

    // Fechas para ABC: siempre en hora argentina, sin depender de la zona horaria del
    // servidor (antes un encuentro a las 21:30 se mandaba con el día siguiente, y el
    // inicio de inscripción salía 3 horas corrido en un servidor en UTC).
    _toDateString(value) {
        return ofertaAbcService.fechaDiaArg(value);
    }

    _toDateTimeLocalString(value) {
        return ofertaAbcService.fechaHoraArg(value);
    }

    // Período de inscripción pedido desde el formulario de edición:
    // { inicio: 'YYYY-MM-DDTHH:mm', fin: 'YYYY-MM-DD' } (hora argentina, como en ABC).
    // null si no se pidió cambiarlo.
    _normalizarPeriodoInscripcion(value) {
        if (!value || (!value.inicio && !value.fin)) return null;
        const inicio = String(value.inicio || '').replace(' ', 'T').slice(0, 16);
        const fin = String(value.fin || '').slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(inicio) || !/^\d{4}-\d{2}-\d{2}$/.test(fin)) {
            const err = new Error('El período de inscripción necesita fecha y hora de inicio y fecha de fin.');
            err.statusCode = 400;
            throw err;
        }
        if (inicio.slice(0, 10) > fin) {
            const err = new Error('El fin de inscripción no puede ser anterior al inicio.');
            err.statusCode = 400;
            throw err;
        }
        return { inicio, fin };
    }

    // Fechas de inscripción para Mongo a partir de lo que quedó en ABC (o, si no se
    // pudo releer, de lo que se pidió), para que la base refleje lo publicado.
    _fechasInscripcionGuardadas(verificacion, periodo = null) {
        const inicio = verificacion?.actual?.inicioa || periodo?.inicio;
        const fin = verificacion?.actual?.fina || periodo?.fin;
        const fechas = {};
        if (inicio) fechas.fechaInicioInscripcion = ofertaAbcService.desdeFechaHoraArg(inicio);
        if (fin) fechas.fechaFinInscripcion = ofertaAbcService.desdeFechaDiaArg(fin);
        return fechas;
    }

    // Lo que se devuelve a la pantalla de la verificación (sin la oferta completa).
    _resumenVerificacion(verificacion) {
        if (!verificacion) return null;
        const { ok, error, diferencias, alertas } = verificacion;
        return { ok, error, diferencias, alertas };
    }

    // Mismo criterio de permisos para editar un curso que en deleteCurso.
    async _puedeEditarCurso(cursoLocal, usuario = {}) {
        if (usuario?.tipoModel === 'Ciie') {
            return String(cursoLocal.ciieId?._id || cursoLocal.ciieId || '') === String(usuario?.referenciaId || '');
        }
        if (usuario?.tipoModel === 'Persona') {
            const asignacionRepo = require('../repos/asignacionRepo');
            const asignaciones = await asignacionRepo.getByAgente(usuario?._id);
            const cargoIds = asignaciones.map(a => String(a.cargoId?._id));
            return cargoIds.includes(String(cursoLocal.cargoId?._id || cursoLocal.cargoId || ''));
        }
        return false;
    }

    // Oferta tal como está hoy en ABC, para precargar el período de inscripción
    // en el formulario de edición.
    async getOfertaAbcDeCurso(cursoId, usuario = {}) {
        const cursoLocalId = this._sanitizeObjectId(cursoId);
        const cursoLocal = cursoLocalId && await cursoLocalRepo.getPorId(cursoLocalId);
        if (!cursoLocal) {
            const err = new Error('Curso local no encontrado.');
            err.statusCode = 404;
            throw err;
        }
        if (!(await this._puedeEditarCurso(cursoLocal, usuario))) {
            const err = new Error('No tenes permisos para ver este curso.');
            err.statusCode = 403;
            throw err;
        }
        const idOfertaOficial = this._sanitizeString(cursoLocal.idOfertaOficial);
        if (!idOfertaOficial) {
            const err = new Error('El curso no está publicado en ABC.');
            err.statusCode = 400;
            throw err;
        }
        const actual = await ejecutarComo(cursoLocal.ciieId?._id || cursoLocal.ciieId,
            () => ofertaAbcService.leerOferta(idOfertaOficial));
        return { idOfertaOficial, actual, alertas: ofertaAbcService.alertasCoherencia(actual) };
    }

    _mapDispositivoAId(dispositivo) {
        const value = this._sanitizeString(dispositivo) || '';
        const mapa = {
            'Taller Fuera de Servicio': '1',
            'Curso Distancia': '2',
            'Taller en Servicio': '3',
            'Ateneo Distancia': '4',
            'MADP + Ateneo': '5',
            'Extensión CIIE': '7',
            'Seminario': '8',
            'Seminario Distancia': '9'
        };
        return mapa[value] || '0';
    }

    // Sigla para anteponer al nombre del curso en la planilla de aprobados por itinerario.
    _siglaDispositivo(dispositivo) {
        const value = this._sanitizeString(dispositivo) || '';
        const mapa = {
            'Taller Fuera de Servicio': 'TFS',
            'Seminario': 'SEM'
        };
        return mapa[value] || '';
    }

    // Año e itinerario se deducen del primer encuentro (en hora argentina). El formulario los
    // propone y se pueden cambiar a mano; acá solo se usan si no vino un valor. null si no hay fechas.
    _primerDiaEncuentro(fechas = []) {
        const dias = (fechas || []).map(f => this._toDateString(f)).filter(Boolean).sort();
        return dias[0] || null;
    }

    _anioDesdeEncuentros(fechas = []) {
        const dia = this._primerDiaEncuentro(fechas);
        return dia ? Number(dia.slice(0, 4)) : null;
    }

    // Cortes tomados de los cursos 2026: enero a marzo = 0, abril a julio = 1, agosto a diciembre = 2.
    // Si se cambian, cambiar también proximoItinerario() en views/pages/curso/cursoLocalList.ejs.
    _itinerarioDesdeEncuentros(fechas = []) {
        const dia = this._primerDiaEncuentro(fechas);
        if (!dia) return null;
        const mes = Number(dia.slice(5, 7));
        if (mes <= 3) return 0;
        return mes <= 7 ? 1 : 2;
    }

    // Itinerarios válidos: 0 = pre-itinerario (febrero), 1 y 2 = cada semestre.
    // Devuelve null si no vino o no es válido; null significa "sin itinerario".
    _normalizarItinerario(valor) {
        if (valor === undefined || valor === null || valor === '') return null;
        const n = Number(valor);
        return [0, 1, 2].includes(n) ? n : null;
    }

    _parseAbcActionResponse(raw) {
        const text = String(raw || '').trim();
        const lower = text.toLowerCase();

        if (!text) {
            return {
                tipo: 'error',
                res: undefined,
                control: undefined,
                mensaje: 'ABC devolvio una respuesta vacia.'
            };
        }

        if (lower.includes('<title>inicio de sesi') || lower.includes('id="loginform"') || lower.includes("id='loginform'")) {
            return {
                tipo: 'login',
                res: undefined,
                control: undefined,
                mensaje: 'La sesion en ABC expiro y se requiere reautenticacion.'
            };
        }

        const parts = text.split('~');
        if (parts.length >= 3) {
            return {
                tipo: 'abc',
                res: parts[0],
                control: parts[1],
                mensaje: parts[2]
            };
        }

        const preview = text.replace(/\s+/g, ' ').slice(0, 180);
        return {
            tipo: 'error',
            res: undefined,
            control: undefined,
            mensaje: `Respuesta inesperada de ABC: ${preview}`
        };
    }

    // ─── Itinerarios disponibles para flyers (incluye pendiente, igual que el comunicado) ──
    async getItinerariosParaFlyers(ciieId) {
        return this.getItinerariosParaComunicado(ciieId);
    }

    // ─── Cursos de un año/itinerario puntual, para armar la lista de flyers ──────
    // Devuelve TODOS los cursos del itinerario sin aplicar los filtros de
    // estado/nivel/dispositivo/área (esos se aplican en el controller sobre este
    // mismo set), para que el desplegable de áreas siempre muestre todas las
    // áreas del itinerario sin importar qué otro filtro esté activo.
    async getCursosDelItinerarioParaFlyers(ciieId, anio, itinerario) {
        const query = {};
        if (ciieId) query.ciieId = this._sanitizeObjectId(ciieId);

        const anioNum = this._toNumberOrNull(anio);
        const itinerarioNum = this._toNumberOrNull(itinerario);
        if (anioNum !== null) query.anio = anioNum;
        if (itinerarioNum !== null) query.itinerario = itinerarioNum;

        const cursos = await CursoLocal.find(query)
            .populate({
                path: 'cargoId',
                populate: {
                    path: 'areaId',
                    select: 'nombre nombreCorto nivel'
                }
            })
            .populate('ciieId', 'nombre clave')
            .sort({ updatedAt: -1 })
            .lean();

        const cursosConEncuentros = await Promise.all(
            cursos.map(async (curso) => {
                const encuentros = await encuentroRepo.getPorCursoId(curso._id);
                return {
                    ...curso,
                    encuentros: encuentros || []
                };
            })
        );

        return cursosConEncuentros;
    }
}

module.exports = new CursoLocalService();
