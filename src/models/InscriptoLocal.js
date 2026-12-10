//inscriptoLocalRepo.js

const mongoose = require('mongoose');

const InscriptoLocalSchema = new mongoose.Schema({
    cursoId: { 
        type: mongoose.Schema.Types.ObjectId, 
        ref: 'CursoLocal', 
        required: true,
        index: true
    },
    idInscripcionOficial: { type: String, unique: true }, 
    
    // Datos identificatorios
    cuil: { type: String, index: true },
    dni: { type: String, index: true },
    apellido: String,
    nombres: String,
    fechaNacimiento: Date,
    
    // Datos de contacto
    domicilio: String,
    telefono: String,
    email: String,
    emailAlternativo: String,
    
    // Datos de ubicación
    localidad: String,
    codigoCiudad: String,
    
    // Datos académicos/profesionales
    anioEgreso: String,
    
    // Metadatos del ABC
    iddocenteOficial: String,
    idCursoOficial: String,
    anioInscripcion: String,
    cohorte: String,

    // Gestión del CIIE
    calificacion: { 
        type: String, 
        // Los mismos valores que el selector de calificación de ABC (cambiacali.php).
        // "Aprobado" y "Desaprobado" son de una versión anterior: no existen en ABC; si
        // aparecen en datos viejos se traducen a Aprobó / No acreditó (ver CALIFICACIONES_VIEJAS).
        enum: ['Asistió', 'No acreditó', 'Aprobó', 'Ausente', 'Sin Calificar', 'Baja de Inscripción'],
        default: 'Sin Calificar'
    },
    // true cuando la calificación la puso el sistema (Ausente por no llegar al 80 % de
    // asistencia). Si después se corrige una falta y vuelve a tener posibilidad, solo se
    // revierte la calificación si fue automática.
    calificacionAutomatica: { type: Boolean, default: false },
    
    // Asistencia por encuentros
    asistencia: [{
        encuentroId: { type: mongoose.Schema.Types.ObjectId, ref: 'Encuentro' },
        estado: { 
            type: String, 
            enum: ['Presente', 'Ausente', 'Pendiente'], 
            default: 'Pendiente' // O 'Ausente' según tu preferencia de carga
        },
        fecha: Date // Duplicamos la fecha aquí para mostrar el historial sin hacer "populate"
    }],
    

    // Impresión del certificado de esta inscripción. Va por inscripción y no por
    // curso porque en los seminarios los certificados se imprimen en distintos momentos.
    certificadoImpreso: {
        impreso: { type: Boolean, default: false },
        fecha: Date,          // última impresión
        impresoPor: String,
        veces: { type: Number, default: 0 }
    },

    // Solo para inscripciones de seminarios: el sitio oficial habilitó el certificado
    // (combinó el seminario con 2 extensiones y figura "Certificó" en combinaciones.php).
    // Lo decide ABC; acá se guarda cuándo se vio por primera vez, para distinguir los
    // recién combinados de los viejos al imprimir.
    //   origen: 'sicaa'   → certificado con el botón de SICAA
    //           'abc'     → ya figuraba certificado en ABC al revisar (lo hizo alguien en el sitio)
    //           'inicial' → carga inicial de los certificados anteriores a este registro
    certificacionSeminario: {
        habilitado: { type: Boolean, default: false },
        fecha: Date,
        registradoPor: String,
        origen: { type: String, enum: ['sicaa', 'abc', 'inicial'] }
    },

    observaciones: String,
    creadoPor: String
}, { timestamps: true });

module.exports = mongoose.model('InscriptoLocal', InscriptoLocalSchema);