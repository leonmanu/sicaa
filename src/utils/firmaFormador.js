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

// Ajustes para firmas con trazos que bajan mucho (por defecto, la firma apoya
// en la línea por su borde inferior y no se toca):
//   base: altura de la imagen (0 = arriba, 1 = abajo) donde está el trazo que
//         debe quedar sobre la línea; lo que está debajo cruza hacia abajo.
//   alto: cuánto más alta que una firma común se dibuja la imagen entera.
//   subir: milímetros que se levanta la firma respecto de esa posición.
const AJUSTES = {
    longobucco_gabriela_filomena: { base: 0.42, alto: 1.8, subir: 2 },
    gerace_muriel: { base: 0.46, alto: 1.7 },
    gadda_apollonio_santiago_daniel: { base: 0.45, alto: 1.7 },
    pombo_stella_maris: { base: 0.57, alto: 1.8 },
    poce_sandra_fabiana: { base: 0.60, alto: 1.4 }
};

// URL pública de la firma, o null si la persona no tiene firma cargada.
function urlFirmaFormador(persona) {
    if (!persona?.apellido) return null;
    const archivo = `${slugPersona(persona)}.png`;
    return fs.existsSync(path.join(CARPETA, archivo)) ? `/img/firmas/${archivo}` : null;
}

// Estilo inline (variables CSS) para la firma de la persona, o '' si no tiene ajuste.
function estiloFirmaFormador(persona) {
    const ajuste = persona?.apellido && AJUSTES[slugPersona(persona)];
    if (!ajuste) return '';
    return `--firma-base: ${ajuste.base ?? 1}; --firma-alto: ${ajuste.alto ?? 1}; --firma-subir: ${ajuste.subir ?? 0}mm;`;
}

module.exports = { urlFirmaFormador, estiloFirmaFormador, slugPersona };
