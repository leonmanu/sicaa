/**
 * Carga inicial del registro de certificados de seminario.
 *
 * Lee del sitio oficial (combinaciones.php, solo lectura) quiénes ya figuran "Certificó"
 * en cada seminario vinculado y, en su inscripción:
 *   - registra el certificado como habilitado (certificacionSeminario, origen 'inicial');
 *   - lo marca como impreso: los certificados anteriores a este registro ya se imprimieron
 *     (decisión del CIIE, 2026-12-10). Así, de ahora en más, "sin imprimir" son solo los nuevos.
 * Los pendientes de certificar no se tocan.
 *
 * Uso:
 *   node --openssl-legacy-provider scripts/registrarSeminariosCertificados.js            (solo muestra qué haría)
 *   node --openssl-legacy-provider scripts/registrarSeminariosCertificados.js --aplicar  (guarda)
 */
require('dotenv').config();
require('../src/config/dnsNode');
const mongoose = require('mongoose');
const Ciie = require('../src/models/Ciie');
const InscriptoLocal = require('../src/models/InscriptoLocal');
const { ejecutarComo } = require('../src/services/contextoCiie');
const acreditacionSeminariosService = require('../src/services/acreditacionSeminariosService');

const APLICAR = process.argv.includes('--aplicar');
const MARCA = 'carga inicial (impresos antes del registro)';

(async () => {
    await mongoose.connect(process.env.MONGO_URI);
    let totalHabilitados = 0, totalImpresos = 0, errores = 0;
    try {
        const ciies = await Ciie.find({ qi: { $nin: [null, ''] } }).lean();
        for (const ciie of ciies) {
            console.log(`\n===== ${ciie.nombre} =====`);
            await ejecutarComo(ciie._id, async () => {
                const seminarios = await acreditacionSeminariosService.getSeminarios(ciie._id);
                for (const seminario of seminarios) {
                    let combinacion;
                    try {
                        combinacion = await acreditacionSeminariosService._leerCombinacion(seminario);
                    } catch (error) {
                        errores += 1;
                        console.log(`  ✘ ${seminario.idOfertaOficial} ${seminario.nombrePropuesta}: ${error.message}`);
                        continue;
                    }
                    const ids = combinacion.personas.filter(p => p.certifico).map(p => p.idInscripcionOficial);
                    const pendientes = combinacion.personas.length - ids.length;
                    if (ids.length === 0) {
                        if (pendientes) console.log(`  · ${seminario.idOfertaOficial} ${seminario.nombrePropuesta}: 0 certificados, ${pendientes} pendiente/s (no se tocan)`);
                        await new Promise(r => setTimeout(r, 500));
                        continue;
                    }

                    const filtro = { idInscripcionOficial: { $in: ids } };
                    const sinRegistrar = await InscriptoLocal.countDocuments({ ...filtro, 'certificacionSeminario.habilitado': { $ne: true } });
                    const sinImpreso = await InscriptoLocal.countDocuments({ ...filtro, 'certificadoImpreso.impreso': { $ne: true } });
                    const enSicaa = await InscriptoLocal.countDocuments(filtro);
                    console.log(`  ✔ ${seminario.idOfertaOficial} ${seminario.nombrePropuesta}: ${ids.length} certificaron en ABC (${enSicaa} en SICAA), a registrar ${sinRegistrar}, a marcar impresos ${sinImpreso}${pendientes ? `, ${pendientes} pendiente/s (no se tocan)` : ''}`);

                    if (APLICAR) {
                        const fecha = new Date();
                        const r1 = await InscriptoLocal.updateMany(
                            { ...filtro, 'certificacionSeminario.habilitado': { $ne: true } },
                            { $set: {
                                'certificacionSeminario.habilitado': true,
                                'certificacionSeminario.fecha': fecha,
                                'certificacionSeminario.registradoPor': MARCA,
                                'certificacionSeminario.origen': 'inicial'
                            } }
                        );
                        const r2 = await InscriptoLocal.updateMany(
                            { ...filtro, 'certificadoImpreso.impreso': { $ne: true } },
                            { $set: { 'certificadoImpreso.impreso': true, 'certificadoImpreso.impresoPor': MARCA } }
                        );
                        totalHabilitados += r1.modifiedCount;
                        totalImpresos += r2.modifiedCount;
                    } else {
                        totalHabilitados += sinRegistrar;
                        totalImpresos += sinImpreso;
                    }
                    await new Promise(r => setTimeout(r, 500));
                }
            });
        }
        console.log(`\n${APLICAR ? 'Guardado' : 'SIMULACIÓN (no se guardó nada; usar --aplicar)'}: ${totalHabilitados} registrados como habilitados, ${totalImpresos} marcados como impresos, ${errores} seminario/s con error de lectura.`);
    } finally {
        await mongoose.disconnect();
    }
})().catch(e => { console.error('❌', e.message); process.exit(1); });
