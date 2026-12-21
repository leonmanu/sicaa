const mongoose = require('mongoose');

// Una por institución: cada CIIE define el cierre y los hashtags de SUS posts.
const configuracionPublicacionesSchema = new mongoose.Schema({
    ciieId: { type: mongoose.Schema.Types.ObjectId, ref: 'Ciie', unique: true, sparse: true },
    // Enlace oficial de inscripción (buscador de ABC del CIIE, o un enlace corto a él).
    // Obligatorio: es el principal en los posts de Facebook; SICAA va como alternativo.
    enlaceInscripcionOficial: { type: String, default: '' },
    requisitosDefaultBullets: {
        type: [String],
        default: ['Ser docente titulado/a o estudiante con más del 80% de materias aprobadas']
    },
    cierreFacebook: { type: String, default: '📢 Compartí esta info con colegas y no te quedes afuera 🚀📚' },
    cierreInstagram: { type: String, default: '👥 Compartí con colegas' },
    hashtagsFijos: { type: [String], default: ['#FormaciónDocente'] }
}, {
    timestamps: true,
    versionKey: false
});

module.exports = mongoose.model('ConfiguracionPublicaciones', configuracionPublicacionesSchema);
