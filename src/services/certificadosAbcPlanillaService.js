// Verifica la coherencia entre las actas de ABC (ya leídas del PDF) y la planilla de
// calificaciones (Google Sheets: DNI, Nombre, Apellido(s), CIIE, ..., Calificación, Aula, Curso).
//
// La planilla puede llegar como CSV subido o como enlace de Google Sheets compartido
// "cualquier persona con el enlace" (se baja como CSV con la exportación de Google).
//
// Cruce: por DNI; si la persona tiene más de un curso, se elige el más parecido por palabras
// (los nombres no coinciden exacto: "TALLER: Identidades Bonaerenses: taller de escritura"
// vs. "Identidades Bonaerenses: Taller de Escritura").

// Errores esperables (planilla vacía, enlace privado, columnas faltantes): se muestran tal cual
class ErrorPlanilla extends Error {}

const normalizar = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

// ─── CSV ───────────────────────────────────────────────────────────────────────

function parsearCsv(texto) {
    texto = texto.replace(/^﻿/, '');
    const primera = texto.split(/\r?\n/, 1)[0] || '';
    const sep = (primera.match(/;/g) || []).length > (primera.match(/,/g) || []).length ? ';' : ',';
    const filas = []; let fila = []; let campo = ''; let comillas = false;
    for (let i = 0; i < texto.length; i++) {
        const ch = texto[i];
        if (comillas) {
            if (ch === '"' && texto[i + 1] === '"') { campo += '"'; i++; }
            else if (ch === '"') comillas = false;
            else campo += ch;
        } else if (ch === '"') comillas = true;
        else if (ch === sep) { fila.push(campo); campo = ''; }
        else if (ch === '\n' || ch === '\r') {
            if (ch === '\r' && texto[i + 1] === '\n') i++;
            fila.push(campo); filas.push(fila); fila = []; campo = '';
        } else campo += ch;
    }
    if (campo || fila.length) { fila.push(campo); filas.push(fila); }
    return filas.filter(f => f.some(c => c.trim()));
}

// Ubica las columnas por el nombre del encabezado (la primera "DNI" si hay dos)
function interpretarPlanilla(filasCsv) {
    if (filasCsv.length < 2) throw new ErrorPlanilla('La planilla está vacía.');
    const enc = filasCsv[0].map(normalizar);
    const col = (...nombres) => enc.findIndex(h => nombres.some(n => h === n || h.startsWith(n)));
    const c = {
        dni: col('dni', 'documento'),
        nombre: col('nombre'),
        apellido: col('apellido'),
        ciie: col('ciie'),
        calificacion: col('calificacion', 'resultado'),
        aula: col('aula'),
        curso: col('curso')
    };
    const faltan = ['dni', 'calificacion', 'curso'].filter(k => c[k] < 0);
    if (faltan.length) {
        throw new ErrorPlanilla(`No encontré en la planilla las columnas: ${faltan.join(', ')}. Tiene que tener encabezados como DNI, Calificación y Curso.`);
    }
    const val = (f, k) => (c[k] >= 0 ? String(f[c[k]] || '').trim() : '');
    return filasCsv.slice(1).map(f => ({
        dni: val(f, 'dni').replace(/\D/g, ''),
        nombre: [val(f, 'apellido'), val(f, 'nombre')].filter(Boolean).join(' '),
        ciie: val(f, 'ciie'),
        calificacion: val(f, 'calificacion'),
        aula: val(f, 'aula'),
        curso: val(f, 'curso')
    })).filter(f => f.dni);
}

// ─── Google Sheets por enlace ──────────────────────────────────────────────────

async function csvDesdeEnlace(url) {
    const id = (String(url).match(/docs\.google\.com\/spreadsheets\/d\/([A-Za-z0-9_-]{20,})/) || [])[1];
    if (!id) throw new ErrorPlanilla('El enlace no es de una planilla de Google Sheets.');
    const gid = (String(url).match(/[#&?]gid=(\d+)/) || [])[1];
    // La URL se arma acá (solo se usa el id), nunca se pide la URL que mandó el usuario
    const exportar = `https://docs.google.com/spreadsheets/d/${id}/export?format=csv${gid ? `&gid=${gid}` : ''}`;
    let resp;
    try {
        resp = await fetch(exportar, { redirect: 'follow', signal: AbortSignal.timeout(30000) });
    } catch (e) {
        throw new ErrorPlanilla('No se pudo descargar la planilla de Google. Probá de nuevo o subí el CSV.');
    }
    const tipo = resp.headers.get('content-type') || '';
    if (!resp.ok || !tipo.includes('text/csv')) {
        throw new ErrorPlanilla('Google no dejó descargar la planilla. Compartila como "Cualquier persona con el enlace puede ver", o descargala como CSV y subila.');
    }
    return resp.text();
}

// ─── Verificación ──────────────────────────────────────────────────────────────

const PALABRAS_VACIAS = new Set(['taller', 'seminario', 'ateneo', 'distancia', 'curso', 'para', 'como', 'desde', 'entre', 'sobre']);

function palabras(curso) {
    return new Set(String(curso || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
        .split(/[^a-z0-9]+/).filter(p => p.length >= 4 && !PALABRAS_VACIAS.has(p))
        .map(p => p.slice(0, 5))); // "diseño"/"diseños" cuentan igual
}

function parecido(a, b) {
    const A = palabras(a), B = palabras(b);
    if (!A.size || !B.size) return 0;
    let comunes = 0;
    A.forEach(p => { if (B.has(p)) comunes++; });
    return comunes / Math.min(A.size, B.size);
}

// datos: lo que guardó el lote al procesar el PDF ({ ciie, actas: [{ titulo, filas: [{ orden, nombre, dni, resultado }] }] })
function verificar(datos, filasPlanilla, cohorte) {
    const avisos = [];
    let planilla = filasPlanilla;

    // Solo la institución y la cohorte del lote (la planilla puede ser de toda la provincia)
    const descartes = [];
    if (datos.ciie && planilla.some(f => f.ciie)) {
        const antes = planilla.length;
        planilla = planilla.filter(f => normalizar(f.ciie) === normalizar(datos.ciie));
        if (antes !== planilla.length) descartes.push(`${antes - planilla.length} de otros CIIE`);
    }
    // El aula empieza con la cohorte de ABC ("2026CH8aula140"). La del lote puede tener un agregado
    // propio ("2026CH8-Sup"): se compara solo la parte "2026CH8", sin confundir CH1 con CH10.
    // Si la cohorte no tiene esa forma o ningún aula la usa (ej. "2026CH-Sup"), no se filtra por cohorte.
    const base = normalizar((String(cohorte).match(/^\s*\d{4}\s*CH\s*\d+/i) || [cohorte])[0]);
    const deLaCohorte = f => {
        if (!f.aula) return true;
        const aula = normalizar(f.aula);
        return aula.startsWith(base) && !/\d/.test(aula.charAt(base.length));
    };
    if (cohorte && planilla.some(f => f.aula) && planilla.some(f => f.aula && deLaCohorte(f))) {
        const antes = planilla.length;
        planilla = planilla.filter(deLaCohorte);
        if (antes !== planilla.length) descartes.push(`${antes - planilla.length} de otras cohortes`);
    }
    if (!planilla.length) {
        throw new ErrorPlanilla(`La planilla no tiene filas de ${datos.ciie || 'este CIIE'} para la cohorte ${cohorte}.`);
    }

    const usadas = new Set();
    let coinciden = 0, registrosAbc = 0;
    for (const acta of datos.actas || []) {
        for (const fila of acta.filas) {
            registrosAbc++;
            const candidatas = planilla
                .map((p, i) => ({ p, i, sim: parecido(acta.titulo, p.curso) }))
                .filter(x => x.p.dni === fila.dni && !usadas.has(x.i))
                .sort((a, b) => b.sim - a.sim);
            const quien = `${fila.nombre} (DNI ${fila.dni})`;
            if (!candidatas.length) {
                avisos.push(`${quien} figura en el acta de ABC de "${acta.titulo}" (${fila.resultado}) pero no está en la planilla.`);
                continue;
            }
            const elegida = candidatas[0];
            if (elegida.sim < 0.4) {
                avisos.push(`${quien}: en ABC está en "${acta.titulo}", pero en la planilla solo figura en "${elegida.p.curso}".`);
                continue;
            }
            usadas.add(elegida.i);
            if (normalizar(elegida.p.calificacion) !== normalizar(fila.resultado)) {
                avisos.push(`${quien} en "${acta.titulo}": el acta de ABC dice "${fila.resultado}" y la planilla "${elegida.p.calificacion || '(vacío)'}".`);
            } else {
                coinciden++;
            }
        }
    }
    planilla.forEach((p, i) => {
        if (!usadas.has(i)) {
            avisos.push(`${p.nombre || 'Sin nombre'} (DNI ${p.dni}) figura en la planilla en "${p.curso}" (${p.calificacion || 'sin calificación'}) pero no en ninguna acta de ABC.`);
        }
    });

    return {
        avisos,
        resumen: { registrosAbc, filasPlanilla: planilla.length, coinciden, descartes }
    };
}

module.exports = { parsearCsv, interpretarPlanilla, csvDesdeEnlace, verificar, ErrorPlanilla };
