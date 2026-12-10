const mongoose = require('mongoose');

// Un PDF de "certificados y actas" de los cursos a distancia de ABC, ya procesado.
// El distintivo se imprime en cada certificado y en el acta de retiro: el primer lote
// de la cohorte es "2026CH2" (letra A, no se imprime); si ABC manda una corrección o
// ampliación, sale como "2026CH2-B", "-C", ... para no confundirlo con lo ya impreso.
const loteCertificadosAbcSchema = new mongoose.Schema({
    ciieId: { type: mongoose.Schema.Types.ObjectId, ref: 'Ciie', required: true },
    cohorte: { type: String, required: true },          // ej. 2026CH2
    letra: { type: String, required: true },            // A, B, C...
    nombreArchivo: { type: String, default: '' },
    hashOriginal: { type: String, required: true },     // para no gastar letra si se sube el mismo PDF
    cantidadCertificados: { type: Number, default: 0 },
    cantidadActas: { type: Number, default: 0 },
    avisos: { type: [String], default: [] },            // control cruzado certificados ↔ actas
    pdfCertificados: { type: Buffer, select: false },
    pdfActas: { type: Buffer, select: false },          // actas de ABC rearmadas (desde formato 2)
    pdfActaRetiro: { type: Buffer, select: false },
    // 2 = certificados, actas y acta de retiro por separado; 3 = además guarda `datos` para
    // verificar contra la planilla. Los lotes sin formato son de la primera prueba: hay que
    // volver a procesarlos.
    formato: { type: Number, default: null },
    // Lo leído del PDF (actas y certificados), para verificar contra la planilla en cualquier momento
    datos: { type: mongoose.Schema.Types.Mixed, select: false },
    // Último control contra la planilla de calificaciones
    verificacion: {
        fecha: Date,
        fuente: String,              // 'csv' | 'enlace'
        resumen: mongoose.Schema.Types.Mixed,
        avisos: [String]
    },
    creadoPor: { type: String, default: '' }
}, {
    timestamps: true,
    versionKey: false
});

loteCertificadosAbcSchema.index({ ciieId: 1, cohorte: 1, letra: 1 }, { unique: true });
loteCertificadosAbcSchema.index({ ciieId: 1, hashOriginal: 1 });

module.exports = mongoose.model('LoteCertificadosAbc', loteCertificadosAbcSchema);
