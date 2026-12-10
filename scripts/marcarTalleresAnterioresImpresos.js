/**
 * Marca como impresos los certificados de los talleres terminados antes de una fecha.
 *
 * Hasta julio de 2026 los certificados se imprimían pero SICAA no lo registraba (el botón
 * de marcar estaba roto y después la marca pasó a ser por persona). Decisión del CIIE
 * (2026-12-10): lo terminado antes del 1/7/2026 ya se imprimió.
 *
 * Alcance: cursos cuyo dispositivo empieza con "Taller" y cuyo último encuentro es anterior
 * a --hasta. Se marcan sus inscripciones aprobadas (Aprobó / Aprobado) que no estén marcadas.
 * Los cursos sin encuentros cargados no se tocan (no se sabe cuándo terminaron): se listan.
 *
 * Uso:
 *   node scripts/marcarTalleresAnterioresImpresos.js                  (simula, corte 2026-07-01)
 *   node scripts/marcarTalleresAnterioresImpresos.js --aplicar
 *   node scripts/marcarTalleresAnterioresImpresos.js --hasta=2026-07-01 --aplicar
 */
require('dotenv').config();
require('../src/config/dnsNode');
const mongoose = require('mongoose');
const CursoLocal = require('../src/models/CursoLocal');
const InscriptoLocal = require('../src/models/InscriptoLocal');
const Encuentro = require('../src/models/Encuentro');

const APLICAR = process.argv.includes('--aplicar');
const argHasta = process.argv.find(a => a.startsWith('--hasta='));
const HASTA = new Date(`${argHasta ? argHasta.slice(8) : '2026-07-01'}T00:00:00-03:00`);
const MARCA = 'carga inicial (impresos antes del registro)';
const APROBADOS = ['Aprobó', 'Aprobado'];

(async () => {
    if (isNaN(HASTA)) throw new Error('Fecha --hasta inválida (formato AAAA-MM-DD).');
    await mongoose.connect(process.env.MONGO_URI);
    try {
        const cursos = await CursoLocal.find({ dispositivo: /^Taller/i })
            .select('nombrePropuesta dispositivo idOfertaOficial').lean();
        let cursosMarcados = 0, personas = 0;
        const sinFecha = [];

        for (const curso of cursos) {
            const ultimo = await Encuentro.findOne({ cursoId: curso._id, fecha: { $ne: null } })
                .sort({ fecha: -1 }).select('fecha').lean();
            const filtro = {
                cursoId: curso._id,
                calificacion: { $in: APROBADOS },
                'certificadoImpreso.impreso': { $ne: true }
            };
            if (!ultimo) {
                const n = await InscriptoLocal.countDocuments(filtro);
                if (n) sinFecha.push(`${curso.idOfertaOficial || '(sin oferta)'} ${curso.dispositivo} — ${curso.nombrePropuesta} (${n} aprobado/s)`);
                continue;
            }
            if (ultimo.fecha >= HASTA) continue;

            const n = await InscriptoLocal.countDocuments(filtro);
            if (!n) continue;
            console.log(`  ✔ ${curso.idOfertaOficial} ${curso.dispositivo} — ${curso.nombrePropuesta} (terminó ${ultimo.fecha.toISOString().slice(0, 10)}): ${n} a marcar`);
            if (APLICAR) {
                const r = await InscriptoLocal.updateMany(filtro, {
                    $set: { 'certificadoImpreso.impreso': true, 'certificadoImpreso.impresoPor': MARCA }
                });
                personas += r.modifiedCount;
            } else {
                personas += n;
            }
            cursosMarcados += 1;
        }

        if (sinFecha.length) {
            console.log('\nSin encuentros cargados (no se tocan):');
            sinFecha.forEach(s => console.log('  · ' + s));
        }
        console.log(`\n${APLICAR ? 'Guardado' : 'SIMULACIÓN (no se guardó nada; usar --aplicar)'}: ${personas} certificado/s marcados como impresos en ${cursosMarcados} taller/es terminados antes del ${HASTA.toISOString().slice(0, 10)}.`);
    } finally {
        await mongoose.disconnect();
    }
})().catch(e => { console.error('❌', e.message); process.exit(1); });
