const crypto = require('crypto');
const mongoose = require('mongoose');
const LoteCertificadosAbc = require('../models/LoteCertificadosAbc');
const { procesar, cohorteDesdeNombre, unir } = require('../services/certificadosAbcPdfService');
const planillaService = require('../services/certificadosAbcPlanillaService');

const LETRAS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

// Lo que se imprime: el primer lote de la cohorte no lleva letra ("2026CH2"); las correcciones sí ("2026CH2-B")
const identificadorDe = (cohorte, letra) => (letra === 'A' ? cohorte : `${cohorte}-${letra}`);

// La cohorte es texto libre corto: no siempre es correlativa (ej. "2026CH-Sup" para la de Superior,
// que coincide en fechas con la última). Letras (con tilde), números, espacio, guion, punto y guion bajo.
const COHORTE_VALIDA = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,19}$/u;

// Para el nombre del archivo descargado: sin tildes ni espacios
const paraArchivo = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w.-]+/g, '_');

const getLista = async (req, res) => {
    try {
        const lotes = await LoteCertificadosAbc.find({ ciieId: req.user.referenciaId })
            .sort({ createdAt: -1 })
            .lean();
        lotes.forEach(l => { l.identificador = identificadorDe(l.cohorte, l.letra); });
        res.render('pages/ciie/certificadosAbc', { lotes, nuevo: req.query.nuevo || null });
    } catch (error) {
        console.error('Error listando lotes de certificados ABC:', error);
        req.flash('error', 'No se pudieron cargar los lotes de certificados.');
        res.redirect('/ciie/dashboard');
    }
};

// Recibe el PDF crudo (Content-Type: application/pdf); nombre y cohorte vienen en headers.
const postSubir = async (req, res) => {
    try {
        const ciieId = req.user.referenciaId;
        const buffer = req.body;
        if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
            return res.status(400).json({ error: 'No llegó ningún PDF.' });
        }

        let nombreArchivo = '';
        try { nombreArchivo = decodeURIComponent(req.get('X-Nombre-Archivo') || ''); } catch (e) { /* nombre ilegible: se ignora */ }
        let cohorteEnviada = '';
        try { cohorteEnviada = decodeURIComponent(req.get('X-Cohorte') || ''); } catch (e) { /* ilegible: se usa la del nombre */ }
        const cohorte = (cohorteEnviada.trim() || cohorteDesdeNombre(nombreArchivo)).replace(/\s+/g, ' ');
        if (!COHORTE_VALIDA.test(cohorte)) {
            return res.status(400).json({ error: 'Indicá la cohorte (hasta 20 caracteres: letras, números, espacio, guion o punto). Ej.: 2026CH2 o 2026CH-Sup.' });
        }

        // El mismo PDF subido otra vez no gasta una letra nueva
        const hashOriginal = crypto.createHash('sha256').update(buffer).digest('hex');
        const existente = await LoteCertificadosAbc.findOne({ ciieId, hashOriginal }).lean();
        if (existente) {
            req.flash('info', `Ese PDF ya estaba procesado como ${identificadorDe(existente.cohorte, existente.letra)}. No se creó un lote nuevo.`);
            return res.json({ id: existente._id, existente: true });
        }

        const usadas = await LoteCertificadosAbc.find({ ciieId, cohorte }).distinct('letra');
        const indice = usadas.reduce((max, l) => Math.max(max, LETRAS.indexOf(l)), -1) + 1;
        if (indice >= LETRAS.length) {
            return res.status(400).json({ error: `La cohorte ${cohorte} ya tiene ${LETRAS.length} lotes.` });
        }
        const letra = LETRAS[indice];
        const identificador = identificadorDe(cohorte, letra);

        let resultado;
        try {
            resultado = await procesar(buffer, identificador);
        } catch (e) {
            return res.status(400).json({ error: e.message });
        }

        const lote = await LoteCertificadosAbc.create({
            ciieId,
            cohorte,
            letra,
            nombreArchivo,
            hashOriginal,
            creadoPor: req.user.email || '',
            formato: 3,
            ...resultado
        });

        req.flash('success', `Listo: lote ${identificador} con ${resultado.cantidadCertificados} certificados y ${resultado.cantidadActas} actas.`);
        res.json({ id: lote._id });
    } catch (error) {
        if (error.code === 11000) {
            return res.status(409).json({ error: 'Se procesó otro PDF de la misma cohorte al mismo tiempo. Probá de nuevo.' });
        }
        console.error('Error procesando PDF de certificados ABC:', error);
        res.status(500).json({ error: 'Error inesperado procesando el PDF.' });
    }
};

// "todo" une los tres en un solo PDF: acta de retiro, certificados y actas
const ARCHIVOS = {
    'certificados': { campos: ['pdfCertificados'], prefijo: 'certificados' },
    'actas': { campos: ['pdfActas'], prefijo: 'actas' },
    'acta-retiro': { campos: ['pdfActaRetiro'], prefijo: 'acta_retiro' },
    'todo': { campos: ['pdfActaRetiro', 'pdfCertificados', 'pdfActas'], prefijo: 'todo' }
};

// El PDF guardado puede llegar como Buffer de Node o como Binary de MongoDB (con `.buffer`, un Uint8Array).
// Ojo: el `.buffer` de un Buffer chico es la memoria compartida de Node, no el archivo: se respeta
// siempre el desplazamiento y el largo de la vista.
const aBuffer = v => {
    if (!v) return null;
    if (Buffer.isBuffer(v)) return v;
    const vista = ArrayBuffer.isView(v) ? v : v.buffer;
    return ArrayBuffer.isView(vista) ? Buffer.from(vista.buffer, vista.byteOffset, vista.byteLength) : null;
};

const getDescarga = async (req, res) => {
    const archivo = ARCHIVOS[req.params.tipo];
    if (!archivo || !mongoose.isValidObjectId(req.params.id)) return res.status(404).send('No encontrado');
    try {
        const lote = await LoteCertificadosAbc.findOne({ _id: req.params.id, ciieId: req.user.referenciaId })
            .select(`${archivo.campos.join(' ')} cohorte letra`) // incluirlos explícito los trae aunque tengan select: false
            .lean();
        const partes = lote ? archivo.campos.map(c => aBuffer(lote[c])) : [];
        if (!lote || partes.some(p => !p)) return res.status(404).send('No encontrado');
        const datos = partes.length === 1 ? partes[0] : await unir(partes);
        res.set({
            'Content-Type': 'application/pdf',
            'Content-Disposition': `inline; filename="${archivo.prefijo}_${paraArchivo(identificadorDe(lote.cohorte, lote.letra))}.pdf"`
        });
        res.send(datos);
    } catch (error) {
        console.error('Error descargando PDF de certificados ABC:', error);
        res.status(500).send('Error descargando el archivo');
    }
};

// Verifica el lote contra la planilla de calificaciones: CSV subido (text/csv) o enlace de Google Sheets ({ enlace })
const postVerificar = async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Lote no encontrado.' });
    try {
        const lote = await LoteCertificadosAbc.findOne({ _id: req.params.id, ciieId: req.user.referenciaId })
            .select('datos cohorte letra') // incluirlo explícito lo trae aunque tenga select: false
            .lean();
        if (!lote) return res.status(404).json({ error: 'Lote no encontrado.' });
        if (!lote.datos) return res.status(400).json({ error: 'Este lote se generó antes de que existiera la verificación: eliminalo y volvé a subir el PDF.' });

        let csv, fuente;
        if (Buffer.isBuffer(req.body)) {
            // Google exporta en UTF-8; un CSV guardado desde Excel puede venir en Windows-1252
            const utf8 = req.body.toString('utf8');
            csv = utf8.includes('�') ? req.body.toString('latin1') : utf8;
            fuente = 'csv';
        } else if (req.body && req.body.enlace) {
            csv = await planillaService.csvDesdeEnlace(req.body.enlace); fuente = 'enlace';
        } else {
            return res.status(400).json({ error: 'Subí el CSV o pegá el enlace de la planilla.' });
        }

        const filas = planillaService.interpretarPlanilla(planillaService.parsearCsv(csv));
        const { avisos, resumen } = planillaService.verificar(lote.datos, filas, lote.cohorte);

        await LoteCertificadosAbc.updateOne({ _id: lote._id }, { verificacion: { fecha: new Date(), fuente, resumen, avisos } });
        req.flash(avisos.length ? 'error' : 'success', avisos.length
            ? `Verificación con la planilla: ${avisos.length} diferencia${avisos.length === 1 ? '' : 's'}.`
            : `Verificación con la planilla: coinciden los ${resumen.coinciden} registros.`);
        res.json({ ok: true });
    } catch (error) {
        if (error instanceof planillaService.ErrorPlanilla) {
            return res.status(400).json({ error: error.message }); // planilla vacía, enlace privado, columnas faltantes...
        }
        console.error('Error verificando lote de certificados ABC con la planilla:', error);
        res.status(500).json({ error: 'Error inesperado verificando la planilla.' });
    }
};

const postEliminar = async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) return res.redirect('/certificados-abc');
    try {
        const lote = await LoteCertificadosAbc.findOneAndDelete({ _id: req.params.id, ciieId: req.user.referenciaId });
        if (lote) req.flash('success', `Se eliminó el lote ${identificadorDe(lote.cohorte, lote.letra)}.`);
    } catch (error) {
        console.error('Error eliminando lote de certificados ABC:', error);
        req.flash('error', 'No se pudo eliminar el lote.');
    }
    res.redirect('/certificados-abc');
};

module.exports = { getLista, postSubir, getDescarga, postVerificar, postEliminar };
