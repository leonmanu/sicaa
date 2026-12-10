const cursoLocalRepo = require('../repos/cursoLocalRepo');
const inscriptoLocalRepo = require('../repos/inscriptoLocalRepo');
const certificadoExternoRepo = require('../repos/certificadoExternoRepo');
const certificadoExternoService = require('./certificadoExternoService');
const sesionService = require('./sesionService');

// Un seminario acredita al combinarse con 2 extensiones. Quién está en condiciones y
// quién ya certificó lo decide y lo guarda el sitio oficial (combinaciones.php): SICAA
// solo lo lee y registra, en cada inscripción, cuándo se habilitó el certificado
// (certificacionSeminario), para poder separar los recién combinados al imprimir.
class AcreditacionSeminariosService {

    async getSeminarios(ciieId) {
        return await cursoLocalRepo.getSeminariosVinculadosPorCiie(ciieId);
    }

    // Lee la combinación; si falla (sesión vencida, respuesta rara) reintenta una vez con login nuevo.
    async _leerCombinacion(seminario) {
        try {
            await sesionService.asegurarSesion();
            return await certificadoExternoService.leerCombinacion(seminario.idOfertaOficial, seminario.idCursoOriginal);
        } catch (error) {
            console.log(`🔄 Re-intentando combinaciones de ${seminario.idOfertaOficial}: ${error.message}`);
            await sesionService.asegurarSesion(true);
            return await certificadoExternoService.leerCombinacion(seminario.idOfertaOficial, seminario.idCursoOriginal);
        }
    }

    // Recorre los seminarios del CIIE consultando combinaciones.php uno por uno
    // (no certifica nada) y devuelve los que tienen alguien pendiente de certificar.
    // De paso registra a quienes ABC ya muestra como "Certificó" y SICAA todavía no
    // tenía (por ejemplo, si se certificó directo en el sitio oficial).
    // onProgreso(actual, total, curso) se llama en cada paso, para emitirlo como evento SSE.
    async generarReporte(ciieId, onProgreso) {
        const seminarios = await this.getSeminarios(ciieId);
        const pendientes = [];
        let detectados = 0;

        for (let i = 0; i < seminarios.length; i++) {
            const seminario = seminarios[i];

            try {
                const combinacion = await this._leerCombinacion(seminario);
                const yaCertificados = combinacion.personas.filter(p => p.certifico).map(p => p.idInscripcionOficial);
                detectados += await inscriptoLocalRepo.registrarCertificacionSeminario(yaCertificados, {
                    origen: 'abc',
                    registradoPor: 'visto en el sitio oficial'
                });

                const cantidadPendientes = combinacion.personas.length
                    ? combinacion.personas.filter(p => !p.certifico).length
                    : combinacion.pendientes;
                if (cantidadPendientes > 0) {
                    const { personas, ...estado } = combinacion;
                    pendientes.push({ curso: seminario, ...estado, pendientes: cantidadPendientes });
                }

                if (onProgreso) {
                    onProgreso({ actual: i + 1, total: seminarios.length, curso: seminario, ok: true, pendientes: cantidadPendientes });
                }
            } catch (error) {
                if (onProgreso) {
                    onProgreso({ actual: i + 1, total: seminarios.length, curso: seminario, ok: false, error: error.message });
                }
            }

            if (i < seminarios.length - 1) {
                await new Promise(resolve => setTimeout(resolve, 800));
            }
        }

        return { pendientes, detectados };
    }

    // Certifica en ABC las combinaciones pendientes de un seminario del CIIE y verifica,
    // persona por persona, que hayan quedado como "Certificó". Los datos que se mandan a
    // ABC se leen en el momento (no se confía en lo que quedó en la pantalla del reporte).
    // Devuelve { certificados, faltan: [nombres], verificado, ... }.
    async certificarUno(idOfertaOficial, ciieId, usuario = {}) {
        const seminario = (await this.getSeminarios(ciieId))
            .find(s => String(s.idOfertaOficial) === String(idOfertaOficial));
        if (!seminario) {
            throw Object.assign(new Error('El seminario no es de tu CIIE o no está vinculado.'), { statusCode: 404 });
        }

        const antes = await this._leerCombinacion(seminario);
        const pendientes = antes.personas.filter(p => !p.certifico);
        if (pendientes.length === 0) {
            return { certificados: 0, faltan: [], verificado: true, mensaje: 'No había nadie pendiente de certificar.' };
        }

        const respuestaAbc = await certificadoExternoRepo.certificar(antes.aprobados, antes.cantcerti, seminario.idCursoOriginal);
        console.log(`📝 ABC certificar ${idOfertaOficial}: ${String(respuestaAbc ?? '').replace(/\s+/g, ' ').trim().slice(0, 200)}`);

        // Verificación: releer y ver quién pasó a "Certificó".
        let despues;
        try {
            despues = await this._leerCombinacion(seminario);
        } catch (error) {
            // La certificación pudo haberse hecho igual; el próximo reporte la va a registrar.
            return {
                certificados: null,
                faltan: [],
                verificado: false,
                mensaje: `Se pidió la certificación pero no se pudo comprobar el resultado (${error.message}). Generá el reporte de nuevo para verificar.`
            };
        }

        const certificaronAhora = new Set(despues.personas.filter(p => p.certifico).map(p => p.idInscripcionOficial));
        const nuevos = pendientes.filter(p => certificaronAhora.has(p.idInscripcionOficial));
        const faltan = pendientes.filter(p => !certificaronAhora.has(p.idInscripcionOficial));

        await inscriptoLocalRepo.registrarCertificacionSeminario(nuevos.map(p => p.idInscripcionOficial), {
            origen: 'sicaa',
            registradoPor: usuario?.email || ''
        });

        return {
            certificados: nuevos.length,
            faltan: faltan.map(p => p.nombre),
            verificado: true
        };
    }

    // Seminarios del CIIE con certificados habilitados que todavía no se imprimieron.
    async getCertificadosSinImprimir(ciieId) {
        const seminarios = await this.getSeminarios(ciieId);
        if (seminarios.length === 0) return [];
        const conteo = await inscriptoLocalRepo.getSeminariosConCertificadosSinImprimir(seminarios.map(s => s._id));
        const porId = new Map(conteo.map(c => [String(c._id), c.cantidad]));
        return seminarios
            .filter(s => porId.has(String(s._id)))
            .map(s => ({
                idOfertaOficial: s.idOfertaOficial,
                nombrePropuesta: s.nombrePropuesta,
                anio: s.anio,
                itinerario: s.itinerario,
                cantidad: porId.get(String(s._id))
            }))
            .sort((a, b) => String(a.nombrePropuesta || '').localeCompare(String(b.nombrePropuesta || ''), 'es'));
    }
}

module.exports = new AcreditacionSeminariosService();
