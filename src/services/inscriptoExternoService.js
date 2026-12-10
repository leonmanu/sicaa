// src/services/inscriptoExternoService.js
const cheerio = require('cheerio');
const inscriptoExternoRepo = require('../repos/inscriptoExternoRepo');
const sesionService = require('./sesionService');

class InscriptoExternoService {

    // Lista de inscriptos de una oferta tal como la devuelve ABC (filas de aaData).
    // Una lista vacía es una respuesta válida (curso sin inscriptos); si ABC no devuelve
    // una lista (sesión vencida, HTML, error), se reintenta una vez con login nuevo y,
    // si sigue fallando, se lanza un error en lugar de devolver [] como si no hubiera nadie.
    async listarCursantes(idInscripcion, idCurso) {
        const esLista = (data) => Boolean(data && typeof data === 'object' && Array.isArray(data.aaData));

        const pedir = async (forzarLogin) => {
            await sesionService.asegurarSesion(forzarLogin);
            await inscriptoExternoRepo.sincronizarFiltros(idInscripcion, idCurso);
            const response = await inscriptoExternoRepo.getRawCursantes(idInscripcion, idCurso);
            return response.data;
        };

        let data = null;
        try {
            data = await pedir(false);
        } catch (error) {
            console.log('⚠️ listarCursantes falló:', error.message);
        }

        if (!esLista(data)) {
            console.log('🔄 Re-intentando listarCursantes con sesión nueva...');
            data = await pedir(true);
        }

        if (!esLista(data)) {
            throw new Error('El sitio oficial no devolvió la lista de inscriptos. Probá de nuevo en unos minutos.');
        }

        const filas = data.aaData;
        const total = Number(data.iTotalDisplayRecords ?? data.iTotalRecords);
        if (Number.isFinite(total) && total > filas.length) {
            throw new Error(`El sitio oficial informa ${total} inscriptos pero devolvió solo ${filas.length}. No se sincronizó para no dejar a nadie afuera.`);
        }

        return filas.sort((a, b) =>
            String(a[1] || '').localeCompare(String(b[1] || ''), 'es', { sensitivity: 'base' })
        );
    }

    async probarFichaDocente(idDocente) {
        try {
            // ✅ AGREGADO: asegurar sesión antes de pedir el HTML
            await sesionService.asegurarSesion();
            let response = await inscriptoExternoRepo.getHtmlDocente(idDocente);
            let html = response.data;

            // ✅ AGREGADO: reintento si la respuesta es la página de login
            if (html.includes('Inicio de Sesión') || typeof html !== 'string' || !html.toLowerCase().includes('<form')) {
                console.log('🔄 Sesión expirada en probarFichaDocente, renovando...');
                await sesionService.asegurarSesion(true);
                response = await inscriptoExternoRepo.getHtmlDocente(idDocente);
                html = response.data;
            }

            if (html.includes('Inicio de Sesión')) {
                return { error: "Sesión expirada incluso tras renovar" };
            }

            if (!html.toLowerCase().includes('<form')) {
                return { error: "No se encontró el formulario" };
            }

            const $ = cheerio.load(html);
            const datos = {};
            $('input[type="text"], input[type="hidden"], input:not([type])').each((i, el) => {
                const name = $(el).attr('name');
                const value = $(el).val();
                if (name) datos[name] = value;
            });

            return datos;

        } catch (error) {
            console.error("Error en probarFichaDocente:", error.message);
            throw error;
        }
    }

    async cambiarNota(idInscripcion, nota, idCursoBase) {
        await sesionService.asegurarSesion();
        let response = await this._postNotaConReintento(idInscripcion, nota, idCursoBase);

        // Reintento solo si ABC devolvió la página de login. Antes se reintentaba ante
        // cualquier respuesta de texto, y eso podía mandar cada nota dos veces con un login extra.
        if (typeof response?.data === 'string' && response.data.includes('Inicio de Sesión')) {
            console.log('🔄 Re-intentando cambiarNota por sesión expirada...');
            sesionService.invalidarSesion();
            await sesionService.asegurarSesion(true);
            response = await this._postNotaConReintento(idInscripcion, nota, idCursoBase);
        }

        this._revisarRespuestaNota(response?.data, idInscripcion, nota);
        return response;
    }

    // Poner una nota es repetible sin riesgo (mandar "Aprobó" dos veces deja "Aprobó"), así que
    // ante un corte de red pasajero o un error del servidor de ABC se reintenta una vez antes de
    // dar por fallado el envío del curso.
    async _postNotaConReintento(idInscripcion, nota, idCursoBase) {
        try {
            return await inscriptoExternoRepo.actualizarCalificacion(idInscripcion, nota, idCursoBase);
        } catch (error) {
            if (!this._esErrorPasajero(error)) throw error;
            console.log(`🔄 Re-intentando nota de ${idInscripcion} tras error pasajero: ${error.code || error.response?.status || error.message}`);
            await new Promise(resolve => setTimeout(resolve, 2000));
            return await inscriptoExternoRepo.actualizarCalificacion(idInscripcion, nota, idCursoBase);
        }
    }

    _esErrorPasajero(error) {
        const status = error?.response?.status;
        if (status) return status >= 500;
        // Sin respuesta: corte de conexión, DNS o tiempo de espera agotado.
        return ['ECONNRESET', 'ECONNABORTED', 'ETIMEDOUT', 'ECONNREFUSED', 'EAI_AGAIN', 'EPIPE', 'ERR_NETWORK']
            .includes(error?.code);
    }

    // ABC siempre contesta cambiacali.php con un mensaje de texto (su propio sitio lo muestra en
    // un alert). Se deja registrado y se corta si vino una página entera o un error de PHP, que
    // no son una confirmación. Una respuesta vacía solo se avisa: no sabemos con certeza si ABC
    // contesta vacío en algún caso válido.
    _revisarRespuestaNota(data, idInscripcion, nota) {
        const texto = typeof data === 'string' ? data.trim() : JSON.stringify(data ?? '');
        const resumen = texto.replace(/\s+/g, ' ').slice(0, 200);

        if (!texto) {
            console.warn(`⚠️ ABC no respondió nada al poner "${nota}" a ${idInscripcion}.`);
            return;
        }
        if (/<html|<body|<form/i.test(texto) || /(Fatal error|Parse error|Uncaught)/i.test(texto)) {
            console.error(`❌ Respuesta inesperada de ABC al poner "${nota}" a ${idInscripcion}: ${resumen}`);
            throw new Error(`ABC no confirmó la nota (respondió: ${resumen.slice(0, 120)})`);
        }
        console.log(`📝 ABC (${idInscripcion} → ${nota}): ${resumen}`);
    }

    _parseRespuestaRegistro(raw) {
        const texto = String(raw ?? '').trim();
        if (texto.length < 3) {
            return { exito: false, mensaje: 'El sistema oficial no devolvió respuesta.' };
        }

        const codigo = parseInt(texto.substring(0, 2), 10);
        const resto = texto.substring(3);

        if (Number.isFinite(codigo) && codigo >= 90) {
            const [idInscripcionOficial, nombreCurso, region, nombreCiie] = resto.split('~');
            return {
                exito: true,
                idInscripcionOficial: idInscripcionOficial || '',
                nombreCurso: nombreCurso || '',
                region: region || '',
                nombreCiie: nombreCiie || ''
            };
        }

        return { exito: false, codigo, mensaje: resto || 'El sistema oficial rechazó la inscripción.' };
    }

    async registrarInscripcion(datos) {
        const intentarPeticion = async (esReintento = false) => {
            await sesionService.asegurarSesion(esReintento);
            return await inscriptoExternoRepo.postRegistrarInscripcion(datos);
        };

        try {
            let response = await intentarPeticion();

            if (typeof response.data === 'string' && response.data.includes('Inicio de Sesión')) {
                console.log('🔄 Sesión expirada en registrarInscripcion, renovando...');
                response = await intentarPeticion(true);
            }

            return this._parseRespuestaRegistro(response.data);
        } catch (error) {
            console.error('Error en registrarInscripcion:', error.message);
            throw error;
        }
    }

    async getDetalleCursantePorIdInscripcion(idInscripcion, idCurso) {
        try {
            // ✅ AGREGADO: asegurar sesión antes de pedir el detalle
            await sesionService.asegurarSesion();
            let response = await inscriptoExternoRepo.getHtmlDocente(idInscripcion, idCurso);

            // ✅ AGREGADO: reintento si el HTML es la página de login
            if (typeof response.data === 'string' && response.data.includes('Inicio de Sesión')) {
                console.log('🔄 Re-intentando getDetalleCursante por sesión expirada...');
                await sesionService.asegurarSesion(true);
                response = await inscriptoExternoRepo.getHtmlDocente(idInscripcion, idCurso);
            }

            return response;
        } catch (error) {
            console.error("Error en getDetalleCursantePorIdInscripcion:", error.message);
            throw error;
        }
    }
}

module.exports = new InscriptoExternoService();