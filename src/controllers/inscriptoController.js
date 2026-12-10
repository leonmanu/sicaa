const inscriptoExternoService = require('../services/inscriptoExternoService')
const inscriptoLocalService = require('../services/inscriptoLocalService')
const cursoLocalService = require('../services/cursoLocalService')
const encuentroService = require('../services/encuentroService')
const asistenciaService = require('../services/asistenciaService')
const QRCode = require('qrcode')
const presentismo = require('../utils/presentismo')

const viewInscripto = async (req, res) => {
    try{
        const { idOfertaOficial } = req.params

        const cursoLocal = await cursoLocalService.getPorIdOfertaOficial(idOfertaOficial)
       
        const inscriptoLocal = await inscriptoLocalService.getPorCursoId(cursoLocal._id)

        res.render('pages/cursante/inscriptoLocalList', { 
            inscriptoExterno: [], // El array raw del ABC
            inscriptoLocal,          // Para comparar quién ya tiene pareja
            cursoLocal,                 // Para llenar el <select> del modal
            title: "Sincronización de Inscripto",
            user: req.user
        });

    } catch (error) {
        console.error('Error en listar inscriptos:', error.message);
        req.flash('error', 'Error asignar cargo.');
        // 5. Manejo de errores (400 para errores de validación/negocio)
        res.redirect(`/pages/error`);
    }
}

const viewListaAsistencia = async (req, res) => {
    try{
        const { idOfertaOficial } = req.params

        const cursoLocal = await cursoLocalService.getPorIdOfertaOficial(idOfertaOficial)
       
        
        const inscriptosLocales = await inscriptoLocalService.getPorCursoId(cursoLocal._id)

        // Extensión CIIE tiene 1 solo encuentro: usamos la planilla vertical
        // para no desperdiciar la hoja en columnas de encuentros que no existen.
        const vista = cursoLocal.dispositivo === 'Extensión CIIE'
            ? 'pages/cursante/listaAsistenciaExtension'
            : 'pages/cursante/listaAsistencia';

        // QR al enlace de inscripción, para quien se presenta sin figurar en
        // el sistema. Si falla o no hay enlace, la planilla sale igual sin QR.
        let qrInscripcion = null;
        if (cursoLocal.enlaceInscripcion) {
            try {
                qrInscripcion = await QRCode.toString(cursoLocal.enlaceInscripcion, {
                    type: 'svg', margin: 0, errorCorrectionLevel: 'L'
                });
            } catch (e) {
                console.error('No se pudo generar el QR de inscripción:', e.message);
            }
        }

        res.render(vista, {
            qrInscripcion,
            inscriptoExterno: [], // El array raw del ABC
            inscriptosLocales,          // Para comparar quién ya tiene pareja
            cursoLocal,                 // Para llenar el <select> del modal
            title: "Sincronización de Inscripto",
            user: req.user
        });

    } catch (error) {
        console.error('Error en listar inscriptos:', error.message);
        req.flash('error', 'Error asignar cargo.');
        // 5. Manejo de errores (400 para errores de validación/negocio)
        res.redirect(`/pages/error`);
    }
}

const viewRegistroCursantes = async (req, res) => {
    try {
        const { idOfertaOficial } = req.params;

        const cursoLocal = await cursoLocalService.getPorIdOfertaOficial(idOfertaOficial);
        const inscriptosLocales = await inscriptoLocalService.getPorCursoId(cursoLocal._id);

        res.render('pages/cursante/registroCursantes', {
            inscriptosLocales,
            cursoLocal,
            title: "Registro de Cursantes",
            user: req.user
        });

    } catch (error) {
        console.error('Error en viewRegistroCursantes:', error.message);
        req.flash('error', 'No se pudo generar el registro de cursantes.');
        res.redirect('back');
    }
}

const viewAsistencia = async (req, res) => {
    try{
        const { idOfertaOficial } = req.params

        const cursoLocal = await cursoLocalService.getPorIdOfertaOficial(idOfertaOficial)

        // Antes de mostrar, se aplica la regla del 80 %: cubre cambios hechos por otros
        // caminos (encuentros agregados o borrados, datos anteriores a la regla).
        await asistenciaService.aplicarReglaPresentismo(cursoLocal)

        const inscriptosLocales = await inscriptoLocalService.getPorCursoId(cursoLocal._id)
        const encuentros = await encuentroService.getPorCursoId(cursoLocal._id)

        const totalEncuentros = presentismo.totalEncuentros(cursoLocal, encuentros)
        const presentismoPorInscripto = {}
        // Casillas que ya no se pueden modificar (posteriores a quedar afuera del 80 %): en la
        // tabla su Ausente se muestra como ✗ suelta, sin recuadro, igual que en "Editar planilla".
        const celdasBloqueadas = new Set()
        inscriptosLocales.forEach(il => {
            presentismoPorInscripto[il.idInscripcionOficial] = presentismo.evaluar(il, encuentros, totalEncuentros)
            encuentros.forEach(enc => {
                if (presentismo.bloqueadoEn(il.asistencia, encuentros, totalEncuentros, enc._id)) {
                    celdasBloqueadas.add(`${il.idInscripcionOficial}|${enc._id}`)
                }
            })
        })

        res.render('pages/cursante/asistencia', {
            encuentros,
            inscriptosLocales,          // Para comparar quién ya tiene pareja
            presentismoPorInscripto,
            celdasBloqueadas,
            totalEncuentros,
            minimoPresentes: presentismo.minimoPresentes(totalEncuentros),
            asistenciaCompleta: presentismo.asistenciaCompleta(inscriptosLocales, encuentros, totalEncuentros),
            porcentajeMinimo: presentismo.PORCENTAJE_MINIMO,
            cursoLocal,                 // Para llenar el <select> del modal
            title: "Sincronización de Inscripto",
            user: req.user
        });

    } catch (error) {
        console.error('Error en listar inscriptos:', error.message);
        req.flash('error', 'Error asignar cargo.');
        // 5. Manejo de errores (400 para errores de validación/negocio)
        res.redirect(`/pages/error`);
    }
}

const getExternosPorIdOfertaOficial = async (req, res) => {
    try {
        const { idOfertaOficial } = req.params;

        // 1. Buscamos los datos del curso local para tener los IDs necesarios
        const cursoLocal = await cursoLocalService.getPorIdOfertaOficial(idOfertaOficial);

        if (!cursoLocal) {
            return res.status(404).json({ error: 'Curso no encontrado en la base local.' });
        }


        // 2. Traemos la lista "raw" desde el scraping del ABC
        const inscriptosRaw = await inscriptoExternoService.listarCursantes(
            cursoLocal.idOfertaOficial, 
            cursoLocal.idCursoOriginal
        );

        // 3. (Opcional pero recomendado) Filtrar aquí los que ya existen
        // Esto evita que el front tenga que procesar de más
        const inscriptoLocal = await inscriptoLocalService.getIdInscripcionPorCursoId(cursoLocal._id);
        
        const nuevos = inscriptosRaw.filter(ins => !inscriptoLocal.includes(String(ins[0])));

        // Ya guardados pero sin datos de la ficha (se completan al sincronizar).
        const incompletos = await inscriptoLocalService.contarIncompletos(cursoLocal._id);

        // 4. Respondemos con JSON (Importante: res.json en lugar de res.send)
        res.json({
            nuevos,
            incompletos,
            totalEnAbc: inscriptosRaw.length
        });

    } catch (error) {
        console.error('Error en listar inscriptos:', error.message);
        // En una petición AJAX, respondemos con un status de error y JSON, NO redirect
        res.status(500).json({ error: error.message || 'No se pudo obtener la lista del ABC.' });
    }
}

const vincularCursantes = async (req, res) => {
    try {
        // 1. Extraemos los datos del body (que vienen del AJAX)
        const { idOfertaOficial, data } = req.body; 

        console.log("idOfertaOficial: ", idOfertaOficial)
        const usuarioEmail = req.user.email; // Obtenemos el email del usuario logueado

        // 2. Pasamos los parámetros al Service
        // data es el array de inscriptos (temporalNuevos en el front)
        const resultado = await inscriptoLocalService.vincularColeccion(data, idOfertaOficial, usuarioEmail);
        
        // No es estrictamente necesario el flash en AJAX si vas a hacer location.reload(),
        // pero lo dejamos por si acaso.
        return res.status(200).json({
            success: true,
            message: resultado.message,
            count: resultado.count,
            completados: resultado.completados,
            fallidos: resultado.fallidos
        });

    } catch (error) {
        console.error('Error al vincular cursantes:', error);
        return res.status(500).json({
            success: false,
            error: error.message || 'Error interno al procesar la vinculación.'
        });
    }
}

const buscarCursantePorValor = async (req, res) => {
    try {
        const { idOfertaOficial } = req.params;
        const { valor } = req.query;

        const cursoLocal = await cursoLocalService.getPorIdOfertaOficial(idOfertaOficial);
        const resultado = await inscriptoLocalService.buscarCursantePorValor(valor, cursoLocal?._id);

        res.json(resultado);
    } catch (error) {
        console.error('Error en buscarCursantePorValor:', error.message);
        res.status(500).json({ error: 'No se pudo buscar el cursante.' });
    }
}

const postAltaManualCursante = async (req, res) => {
    try {
        const { idOfertaOficial } = req.params;
        const nuevoInscripto = await inscriptoLocalService.altaManual(req.body, idOfertaOficial, req.user.email);
        res.status(201).json({ success: true, inscripto: nuevoInscripto });
    } catch (error) {
        console.error('Error en postAltaManualCursante:', error.message);
        res.status(400).json({ success: false, message: error.message || 'No se pudo inscribir al cursante.' });
    }
}

const putCalificacion = async (req, res) => {
    try {
        const { idOfertaOficial, calificaciones } = req.body;
        //console.log("Calificaciones recibidas en el controller:", calificaciones);

        // Aquí deberías llamar a un método en tu service para procesar estas calificaciones
        // Ejemplo: await inscriptoLocalService.actualizarCalificaciones(calificaciones);
        const resultado = await inscriptoLocalService.putCalificacion(idOfertaOficial, calificaciones);
        return res.status(200).json({
            success: true,
            message: resultado.message,
            rechazadas: resultado.rechazadas
        });
    } catch (error) {
        console.error('Error al guardar calificaciones:', error);
        return res.status(500).json({
            success: false,
            error: error.message || 'Error interno al guardar las calificaciones.'
        });
    }
}

const postAsistencia = async (req, res) => {
    try {
        console.log('Datos recibidos para nueva asistencia:', req.body);
        const {encuentroNumero, idOfertaOficial, asistencias} = await req.body;

        //console.log('Datos recibidos para nueva asistencia:', data);
        const resultado = await asistenciaService.postPorIdInscripcionOficial(idOfertaOficial, encuentroNumero, asistencias)
        res.status(201).json(resultado);
    } catch (error) {
        console.error('Error al guardar la asistencia:', error);
        res.status(500).json({ error: 'No se pudo guardar la asistencia.' });
    }
}

const getCierreAdministrativo = async (req, res) => {
    try {
        const { idOfertaOficial } = req.params;
        const estado = await cursoLocalService.getEstadoCierreAdministrativo(idOfertaOficial);
        res.status(200).json(estado);
    } catch (error) {
        const status = error.statusCode || 500;
        res.status(status).json({ error: error.message || 'No se pudo consultar el estado de cierre.' });
    }
}

const postCierreAdministrativo = async (req, res) => {
    try {
        const { idOfertaOficial } = req.params;
        const curso = await cursoLocalService.cerrarCursoAdministrativamente(idOfertaOficial, req.user?.email);
        res.status(200).json({ success: true, curso });
    } catch (error) {
        const status = error.statusCode || 500;
        res.status(status).json({ error: error.message || 'No se pudo cerrar el curso.', motivos: error.motivos });
    }
}

const deleteCierreAdministrativo = async (req, res) => {
    try {
        if (req.user?.tipo !== 'institucion') {
            return res.status(403).json({ error: 'Solo el CIIE puede reabrir un curso cerrado.' });
        }
        const { idOfertaOficial } = req.params;
        const curso = await cursoLocalService.reabrirCursoAdministrativamente(idOfertaOficial, req.user?.email);
        res.status(200).json({ success: true, curso });
    } catch (error) {
        const status = error.statusCode || 500;
        res.status(status).json({ error: error.message || 'No se pudo reabrir el curso.' });
    }
}

// Guarda de una vez lo editado en la planilla de asistencia y calificaciones.
const postPlanilla = async (req, res) => {
    try {
        const { idOfertaOficial } = req.params;
        const cursoLocal = await cursoLocalService.getPorIdOfertaOficial(idOfertaOficial);
        if (!cursoLocal) return res.status(404).json({ error: 'Curso no encontrado.' });

        const { asistencias, calificaciones } = req.body || {};
        const resultado = await asistenciaService.guardarPlanilla(cursoLocal, { asistencias, calificaciones });
        res.status(200).json({ success: true, ...resultado });
    } catch (error) {
        console.error('Error al guardar la planilla:', error.message);
        res.status(error.statusCode || 500).json({ error: error.message || 'No se pudo guardar la planilla.' });
    }
}

module.exports = {
    postPlanilla,
    viewInscripto,
    getExternosPorIdOfertaOficial,
    vincularCursantes,
    viewListaAsistencia,
    viewRegistroCursantes,
    viewAsistencia,
    putCalificacion,
    postAsistencia,
    buscarCursantePorValor,
    postAltaManualCursante,
    getCierreAdministrativo,
    postCierreAdministrativo,
    deleteCierreAdministrativo
}