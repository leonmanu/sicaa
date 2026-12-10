// Procesa el PDF de "certificados y actas" que manda ABC para los cursos a distancia.
// Genera tres PDF: certificados, actas y acta de retiro.
//
// Certificados:
// - Recorta cada uno (recuadro + logo) y lo ubica centrado, 2 por hoja A4, con margen
//   suficiente para que la impresora no corte el borde (en el original está a 4 mm del filo).
// - Los ordena alfabéticamente: el orden es la fila del acta de retiro.
// - Arriba de la línea superior del recuadro, chiquito: "N° 4 | Or. acta 2 | 2026CH2".
//   N° = fila del acta de retiro; Or. acta = n° de orden del cursante dentro de su acta
//   de ABC (las actas no se numeran). La letra de lote aparece solo desde la corrección o
//   ampliación: 2026CH2-B.
// - Único cambio al texto de ABC: el nombre del cursante va en mayúsculas y subrayado.
//
// Actas: se rearman con los mismos datos y el mismo logo (las de ABC traen tabla de 20 filas,
// mucho margen arriba y poco a los costados): hasta 30 registros por hoja, el encabezado
// completo se repite en cada hoja con "Hoja X/Y", curso y "Aprobó" en negrita.
//
// Acta de retiro: misma numeración que los certificados.
// Control cruzado: cada "Aprobó" de las actas debe tener su certificado y viceversa.
//
// Supone el formato actual de ABC (A4, dos certificados por hoja en posiciones fijas,
// fuentes estándar Helvetica, texto sin codificar). Si ABC cambia el formato, falla con
// un mensaje claro en vez de generar algo mal.
const { PDFDocument, PDFName, decodePDFRawStream, rgb, PageSizes, StandardFonts } = require('pdf-lib');

// Zonas de cada certificado en la hoja original (puntos PDF, origen abajo-izquierda).
// `borde` es la línea superior del recuadro.
const ZONAS = [
    { left: 8, right: 587, bottom: 445, top: 834, borde: 830.55 }, // certificado de arriba
    { left: 8, right: 587, bottom: 59, top: 446, borde: 442.20 },  // certificado de abajo
];
const RECUADRO_DERECHA = 583.94;
const LOGO_CERTIFICADO = { left: 85.04, bottom: 447.85, right: 510.24, top: 515.90 }; // logo del certificado de arriba

const [A4_ANCHO, A4_ALTO] = PageSizes.A4;
const MARGEN = 34; // ~12 mm
const NEGRO = rgb(0, 0, 0);

// ─── utilidades de texto ───────────────────────────────────────────────────────

// La fuente estándar (WinAnsi) no codifica todo Unicode: se quitan tildes raras en vez de fallar
const seguro = s => String(s).normalize('NFC').replace(/[^\x00-\xFF]/g, ch =>
    (ch.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\x00-\xFF]/g, '') || '?'));

const normalizar = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

// Mayúsculas sin salir de Latin-1 (p. ej. "ÿ" no tiene mayúscula en WinAnsi: queda igual)
const mayus = s => [...s].map(ch => {
    const u = ch.toUpperCase();
    return u.length === 1 && u.charCodeAt(0) <= 0xFF ? u : ch;
}).join('');

const desescapar = s => s.replace(/\\(.)/g, '$1');
const escapar = s => s.replace(/([\\()])/g, '\\$1');

const aFecha = s => { const [d, m, a] = s.split('/'); return `${a}${m}${d}`; };

// Cohorte a partir del nombre que pone ABC: "La Matanza (Laferrere)_CH2_2026certificados_actas.pdf" -> "2026CH2"
function cohorteDesdeNombre(nombre = '') {
    const m = nombre.match(/CH(\d)_(\d{4})/i);
    return m ? `${m[2]}CH${m[1]}` : '';
}

// Parte un texto en renglones que entren en `ancho`
function partir(txt, fuente, tam, ancho) {
    const res = []; let linea = '';
    for (const p of seguro(txt).split(/\s+/).filter(Boolean)) {
        const prueba = linea ? linea + ' ' + p : p;
        if (!linea || fuente.widthOfTextAtSize(prueba, tam) <= ancho) linea = prueba;
        else { res.push(linea); linea = p; }
    }
    if (linea) res.push(linea);
    return res;
}

// ─── lectura y escritura del contenido de una página ───────────────────────────

function contenido(doc, page) {
    const c = page.node.Contents();
    if (!c) return '';
    const refs = c.asArray ? c.asArray() : [c];
    return refs
        .map(r => Buffer.from(decodePDFRawStream(doc.context.lookup(r)).decode()).toString('latin1'))
        .join('\n');
}

function reemplazarContenido(doc, page, txt) {
    const stream = doc.context.flateStream(Buffer.from(txt, 'latin1'));
    page.node.set(PDFName.of('Contents'), doc.context.register(stream));
}

function lineas(txt) {
    return [...txt.matchAll(/([\d.]+) ([\d.]+) Td \(((?:[^()\\]|\\.)*)\) Tj/g)]
        .map(m => ({ x: +m[1], y: +m[2], s: desescapar(m[3]) }));
}

// Fuente y tamaño vigentes en una posición del contenido (ABC los fija con "BT /F2 12.00 Tf ET")
function fuenteVigente(txt, pos) {
    let res = { nombre: 'F2', tam: 12 };
    for (const m of txt.slice(0, pos).matchAll(/\/(F\d+) ([\d.]+) Tf/g)) res = { nombre: m[1], tam: +m[2] };
    return res;
}

// ─── lectura del PDF de ABC ────────────────────────────────────────────────────

function datosCertificado(ls, z) {
    const enZona = ls.filter(l => l.y > z.bottom && l.y < z.top).sort((a, b) => b.y - a.y);
    const i = enZona.findIndex(l => l.s.startsWith('Certifico que'));
    if (i < 0) return null; // recuadro vacío (ABC completa la última hoja con uno en blanco)
    const m = enZona[i].s.match(/^Certifico que (.+?) DNI: (\d+)/);
    if (!m) return null;
    const j = enZona.findIndex(l => l.s.startsWith('Proyecto N'));
    const curso = enZona.slice(i + 1, j > i ? j : i + 1).map(l => l.s.trim()).join(' ')
        .replace(/\s+-\s+Distancia\s*$/, '');
    const fechas = enZona.map(l => l.s).join(' ').match(/desde (\d{2}\/\d{2}\/\d{4}) hasta (\d{2}\/\d{2}\/\d{4})/);
    return { cursante: m[1].trim(), dni: m[2], curso, desde: fechas?.[1] || null, hasta: fechas?.[2] || null };
}

// Página de acta de ABC: encabezado (si es la primera hoja del acta) y filas de la tabla.
// Las filas se reconocen por posición: orden (x<40), nombre (x<400), documento (x<500), resultado.
function datosActa(ls) {
    const iTitulo = ls.findIndex(l => l.s.startsWith("Curso: '"));
    const iOrden = ls.findIndex(l => l.s.trim() === 'Orden');
    let encabezado = null;
    if (iTitulo >= 0 && iOrden > iTitulo) {
        const region = (ls.find(l => l.s.startsWith('Región:'))?.s || '').replace(/\s{2,}/g, ' ').trim();
        // El título puede venir en varios renglones, hasta la comilla de cierre
        let titulo = ''; let k = iTitulo;
        for (; k < iOrden; k++) {
            titulo += (titulo ? ' ' : '') + ls[k].s.trim();
            if (/'$/.test(ls[k].s.trim())) break;
        }
        titulo = titulo.replace(/^Curso: '/, '').replace(/'$/, '').trim();
        // Renglones de campos: "Área: TODAS     Resolución: 475/23     Nivel: "
        const campos = ls.slice(k + 1, iOrden)
            .map(l => l.s.trim()).filter(Boolean)
            .map(s => s.split(/\s{2,}/).map(p => p.trim()).filter(Boolean));
        encabezado = { region, titulo, campos };
    }
    const yTabla = iOrden >= 0 ? ls[iOrden].y : Infinity;
    const porY = new Map();
    ls.filter(l => l.y < yTabla && l.s.trim()).forEach(l => {
        const clave = l.y.toFixed(1);
        if (!porY.has(clave)) porY.set(clave, { y: l.y });
        const fila = porY.get(clave);
        const col = l.x < 40 ? 'orden' : l.x < 400 ? 'nombre' : l.x < 500 ? 'dni' : 'resultado';
        fila[col] = l.s.trim();
    });
    const filas = [...porY.values()]
        .filter(f => f.dni && /^\d{6,9}$/.test(f.dni))
        .sort((a, b) => b.y - a.y)
        .map(({ orden, nombre, dni, resultado }) => ({ orden: orden || '', nombre: nombre || '', dni, resultado: resultado || '' }));
    return { encabezado, filas };
}

// ─── retoque del certificado original ──────────────────────────────────────────

// Nombre del cursante en mayúsculas y subrayado. Si en mayúsculas el renglón no entra
// en el recuadro, se comprime levemente a lo ancho (Tz) en vez de salirse.
function retocarCertificado(txt, met) {
    const re = /q 0 g BT ([\d.]+) ([\d.]+) Td \(Certifico que ((?:[^()\\]|\\.)*?) DNI: ((?:[^()\\]|\\.)*)\) Tj ET Q/g;
    return txt.replace(re, (todo, xs, ys, nombreEsc, restoEsc, pos) => {
        const x = +xs, y = +ys;
        const { nombre: fuente, tam } = fuenteVigente(txt, pos);
        const metrica = fuente === 'F1' ? met.negrita : met.normal;
        const pre = 'Certifico que ';
        const nombre = mayus(desescapar(nombreEsc));
        const post = ' DNI: ' + desescapar(restoEsc);
        const anchos = [pre, nombre, post].map(t => metrica.widthOfTextAtSize(t, tam));
        const total = anchos.reduce((a, b) => a + b, 0);
        const disponible = RECUADRO_DERECHA - 8 - x;
        const f = total > disponible ? disponible / total : 1;
        const tz = f < 1 ? `${(f * 100).toFixed(2)} Tz ` : '';
        const x1 = x + anchos[0] * f, x2 = x1 + anchos[1] * f, yl = (y - 2).toFixed(2);
        return `q 0 g BT ${tz}${xs} ${ys} Td (${escapar(pre)}) Tj (${escapar(nombre)}) Tj (${escapar(post)}) Tj ET Q`
            + ` q 0 G 0.6 w ${x1.toFixed(2)} ${yl} m ${x2.toFixed(2)} ${yl} l S Q`;
    });
}

// ─── proceso principal ─────────────────────────────────────────────────────────

async function procesar(buffer, identificador) {
    identificador = seguro(identificador);
    let src;
    try {
        src = await PDFDocument.load(buffer);
    } catch (e) {
        throw new Error('El archivo no es un PDF válido.');
    }

    const certs = [];
    const paginasCerts = [];
    const actas = []; // { num (interno), encabezado, filas }

    src.getPages().forEach((page, i) => {
        const ls = lineas(contenido(src, page));
        if (ls.some(l => l.s.startsWith('Certifico que'))) {
            paginasCerts.push(i);
            ZONAS.forEach(z => { const d = datosCertificado(ls, z); if (d) certs.push({ i, z, ...d }); });
            return;
        }
        const { encabezado, filas } = datosActa(ls);
        if (encabezado) actas.push({ num: actas.length + 1, encabezado, filas: [] });
        if (!actas.length) return; // hoja suelta sin encabezado ni acta previa: se ignora
        actas[actas.length - 1].filas.push(...filas); // hoja sin encabezado = continuación
    });

    if (!certs.length) {
        throw new Error('No encontré certificados en el PDF. ¿Es el archivo de certificados y actas de ABC? Si ABC cambió el formato, avisá para adaptarlo.');
    }

    // En qué acta figura cada certificado (por DNI; por curso si figura en más de una)
    // y con qué número de orden dentro de esa acta.
    for (const c of certs) {
        const cand = actas.filter(a => a.filas.some(f => f.dni === c.dni));
        const a = cand.length === 1 ? cand[0] : cand.find(a => normalizar(a.encabezado.titulo).startsWith(normalizar(c.curso)));
        c.acta = a ? a.num : null;
        c.ordenActa = a ? a.filas.find(f => f.dni === c.dni).orden : null;
    }

    const avisos = [];
    certs.filter(c => !c.acta).forEach(c => avisos.push(`Certificado sin acta: ${c.cursante} (DNI ${c.dni}) - ${c.curso}`));
    actas.forEach(a => a.filas.filter(f => f.resultado === 'Aprobó').forEach(f => {
        if (!certs.some(c => c.dni === f.dni && c.acta === a.num)) {
            avisos.push(`Figura "Aprobó" (orden ${f.orden || '?'}) en el acta de "${a.encabezado.titulo}" pero no vino su certificado: ${f.nombre} (DNI ${f.dni})`);
        }
    }));

    certs.sort((a, b) => a.cursante.localeCompare(b.cursante, 'es', { sensitivity: 'base' })
        || a.curso.localeCompare(b.curso, 'es'));
    certs.forEach((c, k) => { c.n = k + 1; });

    // Período total de cursada (para el acta de retiro)
    const desdes = certs.map(c => c.desde).filter(Boolean).sort((a, b) => aFecha(a).localeCompare(aFecha(b)));
    const hastas = certs.map(c => c.hasta).filter(Boolean).sort((a, b) => aFecha(a).localeCompare(aFecha(b)));
    const periodo = desdes.length && hastas.length ? { desde: desdes[0], hasta: hastas[hastas.length - 1] } : null;

    // Nombre en mayúsculas y subrayado (sobre el original, antes de copiarlo)
    const metDoc = await PDFDocument.create();
    const met = {
        normal: await metDoc.embedFont(StandardFonts.Helvetica),
        negrita: await metDoc.embedFont(StandardFonts.HelveticaBold)
    };
    paginasCerts.forEach(i => {
        const p = src.getPage(i);
        reemplazarContenido(src, p, retocarCertificado(contenido(src, p), met));
    });

    const [pdfCertificados, pdfActas, pdfActaRetiro] = await Promise.all([
        armarCertificados(src, certs, identificador),
        armarActas(src, paginasCerts[0], actas, identificador),
        armarActaRetiro(certs, identificador, periodo)
    ]);

    return {
        pdfCertificados: Buffer.from(pdfCertificados),
        pdfActas: Buffer.from(pdfActas),
        pdfActaRetiro: Buffer.from(pdfActaRetiro),
        cantidadCertificados: certs.length,
        cantidadActas: actas.length,
        avisos,
        // Lo leído del PDF, para verificar después contra la planilla sin volver a subirlo
        datos: {
            ciie: (actas[0]?.encabezado.region.match(/CIIE\s+(.+)$/) || [])[1]?.trim() || '',
            actas: actas.map(a => ({ titulo: a.encabezado.titulo, filas: a.filas })),
            certificados: certs.map(c => ({ n: c.n, cursante: c.cursante, dni: c.dni, curso: c.curso, ordenActa: c.ordenActa }))
        }
    };
}

async function armarCertificados(src, certs, identificador) {
    const out = await PDFDocument.create();
    const fuente = await out.embedFont(StandardFonts.Helvetica);
    const gris = rgb(0.35, 0.35, 0.35);
    const tamId = 7;

    // Una sola llamada: comparte el copiador, así el logo se copia una vez y no una por certificado
    const embebidos = await out.embedPages(certs.map(c => src.getPage(c.i)), certs.map(c => c.z));

    const W = A4_ANCHO, H = A4_ALTO;
    const altoMitad = H / 2;

    for (let k = 0; k < embebidos.length; k += 2) {
        const pg = out.addPage([W, H]);
        [0, 1].forEach(j => {
            const e = embebidos[k + j];
            if (!e) return;
            const c = certs[k + j];
            const s = Math.min((W - 2 * MARGEN) / e.width, (altoMitad - MARGEN * 1.2) / e.height);
            const w = e.width * s, h = e.height * s;
            const x = (W - w) / 2, y = (j === 0 ? altoMitad : 0) + (altoMitad - h) / 2;
            pg.drawPage(e, { x, y, xScale: s, yScale: s });

            // Identificador chiquito sobre la línea superior del recuadro, alineado a su borde derecho
            const t = [`N° ${c.n}`, c.ordenActa ? `Or. acta ${c.ordenActa}` : null, identificador].filter(Boolean).join(' | ');
            const xDer = x + (RECUADRO_DERECHA - c.z.left) * s;
            const yBorde = y + (c.z.borde - c.z.bottom) * s;
            pg.drawText(t, { x: xDer - fuente.widthOfTextAtSize(t, tamId), y: yBorde + 3, size: tamId, font: fuente, color: gris });
        });
        if (embebidos[k + 1]) {
            pg.drawLine({ start: { x: 14, y: altoMitad }, end: { x: W - 14, y: altoMitad },
                thickness: 0.4, color: rgb(0.7, 0.7, 0.7), dashArray: [4, 4] }); // línea de corte
        }
    }
    return out.save();
}

// Actas rearmadas: hasta 30 registros por hoja; si hay más, la hoja siguiente repite todo
// el encabezado. Mantiene el diseño de ABC (logo, recuadros, columnas).
const FILAS_POR_HOJA = 30;

async function armarActas(src, paginaConLogo, actas, identificador) {
    const out = await PDFDocument.create();
    const f = await out.embedFont(StandardFonts.Helvetica);
    const fb = await out.embedFont(StandardFonts.HelveticaBold);
    const logo = paginaConLogo !== undefined ? await out.embedPage(src.getPage(paginaConLogo), LOGO_CERTIFICADO) : null;

    const W = A4_ANCHO, H = A4_ALTO;
    const x0 = MARGEN, ancho = W - 2 * MARGEN;
    const tam = 9, pad = 6, grosor = 0.6;
    const gris = rgb(0.35, 0.35, 0.35);
    // Columnas en la proporción de las de ABC (28 / 374 / 85 / 85), con "Orden" apenas más ancha para que entre
    const prop = [33, 369.52, 85.04, 85.04];
    const totalProp = prop.reduce((a, b) => a + b, 0);
    const cols = prop.map(p => p * ancho / totalProp);
    const altoFila = 18;

    const caja = (pg, x, yTop, w, h) => pg.drawRectangle({ x, y: yTop - h, width: w, height: h, borderColor: NEGRO, borderWidth: grosor });
    const texto = (pg, t, x, y, fuente = f, tamanio = tam) => pg.drawText(seguro(t), { x, y, size: tamanio, font: fuente, color: NEGRO });
    const centrado = (pg, t, xIzq, w, y, fuente = f, tamanio = tam) =>
        texto(pg, t, xIzq + (w - fuente.widthOfTextAtSize(seguro(t), tamanio)) / 2, y, fuente, tamanio);

    for (const acta of actas) {
        const { region, titulo, campos } = acta.encabezado;
        const hojas = Math.max(1, Math.ceil(acta.filas.length / FILAS_POR_HOJA));

        for (let h = 0; h < hojas; h++) {
            const pg = out.addPage([W, H]);
            let y = H - 24;

            // Logo
            if (logo) {
                const anchoLogo = 300, s = anchoLogo / logo.width;
                pg.drawPage(logo, { x: (W - anchoLogo) / 2, y: y - logo.height * s, xScale: s, yScale: s });
                y -= logo.height * s + 10;
            }

            // Cohorte y hoja, chiquito, arriba a la derecha
            const guia = `${identificador}  |  Hoja ${h + 1}/${hojas}`;
            pg.drawText(guia, { x: x0 + ancho - f.widthOfTextAtSize(guia, 7), y: y + 2, size: 7, font: f, color: gris });
            y -= 2;

            // Título y región
            caja(pg, x0, y, ancho, 15); centrado(pg, 'ACTA VOLANTE DE CAPACITANDOS EVALUADOS', x0, ancho, y - 11); y -= 15;
            caja(pg, x0, y, ancho, 15); centrado(pg, region, x0, ancho, y - 11, fb); y -= 15;

            // Curso (en negrita) y campos. "Nombre del Capacitador" y las fechas van en su propio recuadro, como en ABC
            const propios = campos.filter(c => /^(Nombre del|Fecha de)/.test(c[0]));
            const enCurso = campos.filter(c => !propios.includes(c));
            const pre = 'Curso: ';
            const renglonesTitulo = partir(titulo, fb, tam, ancho - 2 * pad - f.widthOfTextAtSize(pre, tam));
            const altoCurso = 8 + renglonesTitulo.length * 12 + enCurso.length * 16 + 4;
            caja(pg, x0, y, ancho, altoCurso);
            let yt = y - 14;
            texto(pg, pre, x0 + pad, yt);
            renglonesTitulo.forEach((r, i) => texto(pg, r, x0 + pad + f.widthOfTextAtSize(pre, tam), yt - i * 12, fb));
            yt -= renglonesTitulo.length * 12 + 6;
            const renglonCampos = (partes, yy) => {
                let x = x0 + pad;
                partes.forEach((p, i) => {
                    const slot = x0 + pad + i * 125; // columnas parejas, como en ABC
                    x = Math.max(x, slot);
                    texto(pg, p, x, yy);
                    x += f.widthOfTextAtSize(seguro(p), tam) + 18;
                });
            };
            enCurso.forEach(partes => { renglonCampos(partes, yt); yt -= 16; });
            y -= altoCurso;
            propios.forEach(partes => { caja(pg, x0, y, ancho, 17); renglonCampos(partes, y - 12); y -= 17; });

            // Tabla
            y -= 4;
            const encabezadosTabla = ['Orden', 'Apellido y Nombre', 'Documento', 'Resultado'];
            let x = x0;
            encabezadosTabla.forEach((t, i) => { caja(pg, x, y, cols[i], 20); centrado(pg, t, x, cols[i], y - 13); x += cols[i]; });
            y -= 20;
            // Se completa con filas en blanco hasta 30, para que la tabla ocupe la hoja como en ABC
            const filasHoja = acta.filas.slice(h * FILAS_POR_HOJA, (h + 1) * FILAS_POR_HOJA);
            const vacia = { orden: '', nombre: '', dni: '', resultado: '' };
            while (filasHoja.length < FILAS_POR_HOJA) filasHoja.push(vacia);
            filasHoja.forEach(fila => {
                x = x0;
                const yy = y - 12.5;
                caja(pg, x, y, cols[0], altoFila); centrado(pg, fila.orden, x, cols[0], yy); x += cols[0];
                caja(pg, x, y, cols[1], altoFila);
                const nombre = partir(fila.nombre, f, tam, cols[1] - 2 * pad)[0] || '';
                texto(pg, nombre, x + pad / 2, yy); x += cols[1];
                caja(pg, x, y, cols[2], altoFila); centrado(pg, fila.dni, x, cols[2], yy); x += cols[2];
                caja(pg, x, y, cols[3], altoFila);
                centrado(pg, fila.resultado, x, cols[3], yy, fila.resultado === 'Aprobó' ? fb : f);
                y -= altoFila;
            });
        }
    }
    return out.save();
}

async function armarActaRetiro(certs, identificador, periodo) {
    const doc = await PDFDocument.create();
    const f = await doc.embedFont(StandardFonts.Helvetica);
    const fb = await doc.embedFont(StandardFonts.HelveticaBold);
    const ancho = A4_ALTO, alto = A4_ANCHO; // apaisada
    const m = 28, tam = 8, interl = 10, pad = 3;
    const diaMes = d => (d ? d.slice(0, 5) : ''); // 06/08/2026 -> 06/08
    // La columna I-F (inicio y fin de cada curso) solo aparece si no todos comparten las fechas:
    // si son iguales, ya figuran en el título y la columna repetiría lo mismo en cada fila.
    const variasFechas = new Set(certs.map(c => `${c.desde}-${c.hasta}`)).size > 1;
    // [título, ancho, valor (lista de renglones o texto), centrada]
    const cols = [
        ['N°', 26, c => String(c.n), true],
        ['Cursante', 150, c => c.cursante],
        ['DNI', 58, c => c.dni],
        ['Calificación', 56, () => 'Aprobó'],
        ['Or. acta', 38, c => c.ordenActa || '', true],
        ...(variasFechas ? [['I-F', 32, c => [diaMes(c.desde), diaMes(c.hasta)].filter(Boolean), true]] : []),
        ['Curso', variasFechas ? 212 : 244, c => c.curso],
        ['Firma', 100, () => ''],
        ['Fecha', 58, () => ''],
    ];
    cols.push(['Observación', ancho - 2 * m - cols.reduce((a, col) => a + col[1], 0), () => '']);
    const gris = rgb(0.6, 0.6, 0.6);
    const titulo = 'Retiro de certificados Virtuales abc';
    const corta = d => d.replace(/\/\d{2}(\d{2})$/, '/$1'); // 06/08/2026 -> 06/08/26
    const subtitulo = [identificador, periodo ? `${corta(periodo.desde)} - ${corta(periodo.hasta)}` : null].filter(Boolean).join(' | ');

    let pg, y, nPag = 0;
    const encabezado = () => {
        pg = doc.addPage([ancho, alto]);
        nPag++;
        y = alto - m;
        pg.drawText(titulo, { x: m, y: y - 14, size: 14, font: fb });
        pg.drawText(subtitulo, { x: m + fb.widthOfTextAtSize(titulo, 14) + 10, y: y - 14, size: 14, font: fb, color: rgb(0.3, 0.3, 0.3) });
        const hoja = `Hoja ${nPag}`;
        pg.drawText(hoja, { x: ancho - m - f.widthOfTextAtSize(hoja, 8), y: y - 12, size: 8, font: f, color: gris });
        y -= 26;
        const altoEnc = 16;
        let x = m;
        pg.drawRectangle({ x: m, y: y - altoEnc, width: ancho - 2 * m, height: altoEnc, color: rgb(0.92, 0.92, 0.92) });
        cols.forEach(([t, w]) => {
            pg.drawRectangle({ x, y: y - altoEnc, width: w, height: altoEnc, borderColor: gris, borderWidth: 0.5 });
            pg.drawText(t, { x: x + (w - fb.widthOfTextAtSize(t, tam)) / 2, y: y - 11, size: tam, font: fb });
            x += w;
        });
        y -= altoEnc;
    };

    encabezado();
    for (const c of certs) {
        const lineasCelda = cols.map(([, w, valor]) => {
            const v = valor(c);
            return Array.isArray(v) ? v : partir(v, f, tam, w - 2 * pad); // lista = renglones ya armados
        });
        const altoFila = Math.max(22, Math.max(...lineasCelda.map(l => l.length)) * interl + 2 * pad + 2);
        if (y - altoFila < m) encabezado();
        let x = m;
        cols.forEach(([, w, , centrada], k) => {
            pg.drawRectangle({ x, y: y - altoFila, width: w, height: altoFila, borderColor: gris, borderWidth: 0.5 });
            const ls = lineasCelda[k];
            const y0 = y - (altoFila - ls.length * interl) / 2 - tam + 1;
            ls.forEach((l, i) => {
                const xt = centrada ? x + (w - f.widthOfTextAtSize(l, tam)) / 2 : x + pad;
                pg.drawText(l, { x: xt, y: y0 - i * interl, size: tam, font: f });
            });
            x += w;
        });
        y -= altoFila;
    }
    return doc.save();
}

// Une varios PDF en uno (para el botón "Todo")
async function unir(buffers) {
    const out = await PDFDocument.create();
    for (const b of buffers.filter(Boolean)) {
        const doc = await PDFDocument.load(b);
        (await out.copyPages(doc, doc.getPageIndices())).forEach(p => out.addPage(p));
    }
    return Buffer.from(await out.save());
}

module.exports = { procesar, cohorteDesdeNombre, unir };
