const mongoose = require('mongoose');

const plantillaDispositivoSchema = new mongoose.Schema({
    dispositivo: { type: String, required: true, unique: true },
    nombrePlural: { type: String, required: true },
    hashtag: { type: String, default: '' },
    // Textos del post grupal (los de fábrica están en CATEGORIAS de publicacionService;
    // una vez guardada, la plantilla manda y un campo vacío es "sin esa línea").
    // En el encabezado, {ciie} se reemplaza por el nombre del CIIE ("CIIE Laferrere").
    encabezado: { type: String, default: '' },
    lineaInscripcion: { type: String, default: '' },
    lineaExtra: { type: String, default: '' },
    queSonBullets: { type: [String], default: [] },
    requisitosBullets: { type: [String], default: [] }
}, {
    timestamps: true,
    versionKey: false
});

module.exports = mongoose.model('PlantillaDispositivo', plantillaDispositivoSchema);
