const express = require('express');
const router = express.Router();
const { soloCiie } = require('../middleware/auth');
const { getLista, postSubir, getDescarga, postVerificar, postEliminar } = require('../controllers/certificadosAbcController');

// El PDF llega crudo (no hay multer en el proyecto); los lotes grandes de ABC rondan 1-3 MB
const pdfCrudo = express.raw({ type: 'application/pdf', limit: '30mb' });
// La planilla en CSV puede ser de toda la provincia; llega cruda para detectar la codificación
const csvTexto = express.raw({ type: ['text/csv', 'text/plain'], limit: '40mb' });

router
    .get('/', soloCiie, getLista)
    .post('/', soloCiie, pdfCrudo, postSubir)
    .post('/:id/verificar', soloCiie, csvTexto, postVerificar)
    .get('/:id/:tipo', soloCiie, getDescarga)
    .post('/:id/eliminar', soloCiie, postEliminar);

module.exports = router;
