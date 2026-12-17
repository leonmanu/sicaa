const mongoose = require('mongoose');

const cursoSchema = new mongoose.Schema({
    // Identificadores Oficiales
    idOfertaOficial: { type: String },
    idCursoOriginal: { type: String },
    idCiieOriginal: { type: String },
    
    // Datos de la Propuesta
    nombrePropuesta: { type: String },
    dispositivo: { type: String },
    formadorAbc: { type: String },
    tituloFormulario: { type: String, default: '' },

    // Datos opcionales para el flyer (solo se muestran si tienen contenido)
    ubicacion: { type: String, default: '' },
    detalleFlyer: { type: String, default: '' },
    invitadosFlyer: { type: String, default: '' },

    // Tiempos
    anio: Number,
    cohorte: { type: Number, default: 0 },
    itinerario: { type: Number, enum: [0, 1, 2, null], default: null }, // 0 = pre-itinerario (febrero), 1 y 2 = semestres; null = sin itinerario
    idformato: {
        type: String,
        enum: ['1', '2', '3', '4', '5'], // 1: Sin definir, 2: Presencial, 3: Sincrónico Virtual, 4: Virtual (legado), 5: Combinado
        default: '1'
    },
    fechaInicioInscripcion: Date,
    fechaFinInscripcion: Date,
    cantidadEncuentros: { type: Number, default: 1 },

    // Estado y Cupos
    disponible: String,
    cupo: Number,
    certifica: String,
    alcance: { type: Number, enum: [1, 2], default: 1 },

    // Enlaces
    enlaceInscripcion: String,

    // Relaciones Locales
    cargoId: { type: mongoose.Schema.Types.ObjectId, ref: 'Cargo' },
    ciieId: { type: mongoose.Schema.Types.ObjectId, ref: 'Usuario' },
    cursoBaseId: { type: mongoose.Schema.Types.ObjectId, ref: 'CursoBase' },
    
    estado: { 
        type: String, 
        enum: ['pendiente', 'vinculado', 'modificacion_pendiente', 'eliminacion_pendiente', 'dormido'],
        default: 'pendiente' 
    },
    datosPrevios: {
        type: mongoose.Schema.Types.Mixed,
        default: null
    },
    // Cambios propuestos por un/a docente sobre un curso ya vinculado a ABC,
    // pendientes de que el CIIE los apruebe o rechace (no se aplican solos).
    propuestaEdicion: {
        type: mongoose.Schema.Types.Mixed,
        default: null
    },
    calificaciones: {
        estado: {
            type: String,
            enum: ['sin_cargar', 'pendiente_envio', 'enviado'],
            default: 'sin_cargar'
        },
        fechaEnvio: Date,
        enviadoPor: String,
        // true si, ya enviado, se cambió alguna nota en SICAA: el curso vuelve a
        // 'pendiente_envio' para que se pueda reenviar. Se limpia al enviar.
        modificadoDespuesDelEnvio: Boolean
    },
    impresionDocumentos: {
        certificadosImpresos: { type: Boolean, default: false },
        actaImpresa: { type: Boolean, default: false },
        fechaCertificadosImpresos: Date,
        fechaActaImpresa: Date,
        actualizadoPor: String
    },
    // Cierre administrativo: certifica que asistencia y calificaciones están
    // completas. Lo abre cualquiera con acceso al curso, pero solo el CIIE
    // puede reabrirlo una vez cerrado.
    cierreAdministrativo: {
        cerrado: { type: Boolean, default: false },
        fecha: Date,
        cerradoPor: String
    },

    // Publicación en sitio visual Drupal
    publicacionDrupal: {
        nodeId: { type: String },
        nivel: { type: String },
        materia: { type: String },
        modalidad: { type: String },
        formatoDictado: { 
            type: String,
            enum: ['Asincrónico (239)', 'Presencial (237)', 'Sincrónico (238)', 'Virtual (236)']
        },
        puntaje: { type: Number },
        duracion: { type: String },
        diasHorarios: { type: String },
        sede: { type: String },
        organiza: { type: String },
        publicado: { type: Boolean, default: false }
    },
    cantidadHoras:   { type: Number, default: 0 },
    cargosInvitados: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Cargo' }],

    creadoPor: { type: String }
}, { 
    timestamps: true, 
    versionKey: false,
    toJSON: { virtuals: true },
    toObject: { virtuals: true }
});

module.exports = mongoose.model('CursoLocal', cursoSchema);