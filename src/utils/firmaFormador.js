const fs = require('fs');
const path = require('path');

// Firmas escaneadas de los formadores, solo para los certificados (no para las actas).
// Cada archivo se llama como la Persona del formador: "apellido_nombre.png", en
// minúsculas, sin tildes ni eñes (ej. "Zacañino, Liliana" → zacanino_liliana.png).
const CARPETA = path.join(__dirname, '..', 'public', 'img', 'firmas');

const slugPersona = (persona = {}) => `${persona.apellido || ''} ${persona.nombre || ''}`
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');

// URL pública de la firma, o null si la persona no tiene firma cargada.
function urlFirmaFormador(persona) {
    if (!persona?.apellido) return null;
    const archivo = `${slugPersona(persona)}.png`;
    return fs.existsSync(path.join(CARPETA, archivo)) ? `/img/firmas/${archivo}` : null;
}

module.exports = { urlFirmaFormador, slugPersona };
