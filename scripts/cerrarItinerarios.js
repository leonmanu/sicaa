/**
 * Deja impresos y cerrados los cursos de los itinerarios indicados (decisión del CIIE,
 * 2026-12-10: 2026 I0 e I1 ya están cerrados e impresos).
 *  - Impresión: marca como impresos los certificados a imprimir que falten. En talleres y
 *    otros cursos, los aprobados; en seminarios, solo los habilitados por ABC (los no
 *    combinados no tienen certificado). Las extensiones no se imprimen.
 *  - Cierre: cierra los cursos abiertos con la misma validación que el botón (asistencia y
 *    calificaciones completas). Los que no la pasan se listan con el motivo y no se tocan.
 *
 * Uso: node scripts/cerrarItinerarios.js --anio=2026 --itinerarios=0,1 [--aplicar]
 */
require('dotenv').config();
require('../src/config/dnsNode');
const mongoose = require('mongoose');
const CursoLocal = require('../src/models/CursoLocal');
const InscriptoLocal = require('../src/models/InscriptoLocal');
const cursoLocalService = require('../src/services/cursoLocalService');

const arg = (n) => (process.argv.find(a => a.startsWith(`--${n}=`)) || '').split('=')[1];
const APLICAR = process.argv.includes('--aplicar');
const ANIO = Number(arg('anio'));
const ITIS = String(arg('itinerarios') || '').split(',').filter(Boolean).map(Number);
const MARCA = 'carga inicial (impresos antes del registro)';
const QUIEN = 'carga inicial (itinerario cerrado por el CIIE)';

(async () => {
    if (!ANIO || !ITIS.length) throw new Error('Indicá --anio=AAAA --itinerarios=0,1');
    await mongoose.connect(process.env.MONGO_URI);
    try {
        const cursos = await CursoLocal.find({
            anio: { $in: [ANIO, String(ANIO)] },
            itinerario: { $in: ITIS.flatMap(i => [i, String(i)]) },
            idOfertaOficial: { $nin: [null, ''] }
        }).select('idOfertaOficial nombrePropuesta dispositivo itinerario cierreAdministrativo').lean();

        let impresos = 0, cerrados = 0;
        const noCerrables = [];
        for (const c of cursos) {
            const disp = c.dispositivo || '';
            if (!cursoLocalService._esExtensionDispositivo(disp)) {
                const filtro = /^Seminario/i.test(disp)
                    ? { cursoId: c._id, 'certificacionSeminario.habilitado': true }
                    : { cursoId: c._id, calificacion: { $in: ['Aprobó', 'Aprobado'] } };
                filtro['certificadoImpreso.impreso'] = { $ne: true };
                const n = await InscriptoLocal.countDocuments(filtro);
                if (n) {
                    console.log(`  🖨  I${c.itinerario} ${c.idOfertaOficial} ${disp} — ${c.nombrePropuesta}: ${n} a marcar impresos`);
                    if (APLICAR) {
                        const r = await InscriptoLocal.updateMany(filtro, { $set: { 'certificadoImpreso.impreso': true, 'certificadoImpreso.impresoPor': MARCA } });
                        impresos += r.modifiedCount;
                    } else impresos += n;
                }
            }

            if (!c.cierreAdministrativo?.cerrado) {
                const estado = await cursoLocalService.getEstadoCierreAdministrativo(c.idOfertaOficial);
                if (!estado.puedeCerrarse) {
                    noCerrables.push(`I${c.itinerario} ${c.idOfertaOficial} ${disp} — ${c.nombrePropuesta}: ${JSON.stringify(estado.motivos)}`);
                    continue;
                }
                console.log(`  🔒 I${c.itinerario} ${c.idOfertaOficial} ${disp} — ${c.nombrePropuesta}: a cerrar`);
                if (APLICAR) await cursoLocalService.cerrarCursoAdministrativamente(c.idOfertaOficial, QUIEN);
                cerrados += 1;
            }
        }
        if (noCerrables.length) {
            console.log('\nNo se pueden cerrar (no se tocan):');
            noCerrables.forEach(s => console.log('  · ' + s));
        }
        console.log(`\n${APLICAR ? 'Guardado' : 'SIMULACIÓN (no se guardó nada; usar --aplicar)'}: ${cursos.length} cursos revisados, ${impresos} certificado/s marcados impresos, ${cerrados} curso/s cerrados, ${noCerrables.length} sin poder cerrar.`);
    } finally {
        await mongoose.disconnect();
    }
})().catch(e => { console.error('❌', e.message); process.exit(1); });
