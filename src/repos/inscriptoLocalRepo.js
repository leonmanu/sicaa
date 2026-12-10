//inscriptoLocalRepo.js

const mongoose = require('mongoose');

const InscriptoLocal = require('../models/InscriptoLocal');

class InscriptoLocalRepo {
    
    // Para guardar la lista filtrada de una sola vez
    async saveMany(dataArray) {
        try {
            // insertMany es mucho más rápido para listas grandes
            return await InscriptoLocal.insertMany(dataArray);
        } catch (error) {
            console.error('Error en InscriptoLocalRepo.saveMany:', error.message);
            throw error;
        }
    }

    async getPorIdOfertaOficial(ofertaId) {
        try {
            return await InscriptoLocal.find({ 
                idOfertaOficial: ofertaId 
            }).lean();
        } catch (error) {
            // Corregido el nombre del log para que no te confunda
            console.error('Error en InscriptoLocalRepo.getPorIdOfertaOficial:', error.message);
            throw error;
        }
    }

    // Este lo necesita tu Service para el filtro de duplicados
    async getIdInscripcionPorCursoId(cursoId) {
        try {
            const inscripciones = await InscriptoLocal.find({ cursoId }, 'idInscripcionOficial').lean();

            return inscripciones.map(i => i.idInscripcionOficial);
        } catch (error) {
            console.error('Error en InscriptoLocalRepo.getIdsPorCurso:', error.message);
            throw error;
        }
    }

        async getPorListaDeCursos(cursoIds) {
        try {
            // Buscamos todos los inscriptos cuyo cursoId esté en nuestro array
            return await InscriptoLocal.find({ 
                cursoId: { $in: cursoIds } 
            }).lean();
        } catch (error) {
            console.error('Error en inscriptoRepo:', error.message);
            throw error;
        }
    }

    // Marca (o desmarca) como impreso el certificado de las inscripciones de un curso,
    // identificadas por DNI (los certificados salen del PDF oficial, que trae DNI).
    // updateMany: no pasa por las validaciones del esquema (hay calificaciones
    // guardadas como 'Aprobó', que el enum del modelo no incluye).
    async marcarCertificadoImpreso(cursoId, dnis, impreso, usuarioEmail) {
        const filtro = { cursoId, dni: { $in: dnis } };
        const update = impreso
            ? {
                $set: {
                    'certificadoImpreso.impreso': true,
                    'certificadoImpreso.fecha': new Date(),
                    'certificadoImpreso.impresoPor': usuarioEmail || ''
                },
                $inc: { 'certificadoImpreso.veces': 1 }
            }
            : {
                $set: { 'certificadoImpreso.impreso': false },
                $unset: { 'certificadoImpreso.fecha': '', 'certificadoImpreso.impresoPor': '' }
            };
        const resultado = await InscriptoLocal.updateMany(filtro, update);
        return resultado.modifiedCount;
    }

    // Registra el certificado de seminario habilitado por ABC para esas inscripciones
    // (por idInscripcionOficial). No pisa a quien ya estaba registrado: se conserva la
    // primera fecha. Devuelve cuántas se registraron ahora.
    async registrarCertificacionSeminario(idsInscripcionOficial, { registradoPor, origen, fecha = new Date() }) {
        if (!idsInscripcionOficial?.length) return 0;
        const resultado = await InscriptoLocal.updateMany(
            {
                idInscripcionOficial: { $in: idsInscripcionOficial.map(String) },
                'certificacionSeminario.habilitado': { $ne: true }
            },
            {
                $set: {
                    'certificacionSeminario.habilitado': true,
                    'certificacionSeminario.fecha': fecha,
                    'certificacionSeminario.registradoPor': registradoPor || '',
                    'certificacionSeminario.origen': origen
                }
            }
        );
        return resultado.modifiedCount;
    }

    // Cursos (de los indicados) con certificados de seminario habilitados que todavía no
    // se imprimieron: [{ _id: cursoId, cantidad }].
    async getSeminariosConCertificadosSinImprimir(cursoIds) {
        return await InscriptoLocal.aggregate([
            {
                $match: {
                    cursoId: { $in: cursoIds.map(id => new mongoose.Types.ObjectId(id)) },
                    'certificacionSeminario.habilitado': true,
                    'certificadoImpreso.impreso': { $ne: true }
                }
            },
            { $group: { _id: '$cursoId', cantidad: { $sum: 1 } } }
        ]);
    }

    async crear(data) {
        return await InscriptoLocal.create(data);
    }

    // Solo pisa los campos que se le pasan (datos personales leídos de la ficha de ABC);
    // calificación, asistencia y demás datos del CIIE no se tocan.
    async actualizarDatosPersonales(id, datos) {
        return await InscriptoLocal.findByIdAndUpdate(id, { $set: datos }, { new: true }).lean();
    }

    // Inscriptos guardados sin CUIL: la ficha de ABC no se pudo leer cuando se los agregó.
    // ($in con null también encuentra los que no tienen el campo).
    // cambios: [{ _id, calificacion, calificacionAutomatica }]
    async setCalificacionesPorId(cambios = []) {
        if (!cambios.length) return null;
        return await InscriptoLocal.bulkWrite(cambios.map(c => ({
            updateOne: {
                filter: { _id: c._id },
                update: { $set: { calificacion: c.calificacion, calificacionAutomatica: Boolean(c.calificacionAutomatica) } }
            }
        })));
    }

    async getIncompletosPorCursoId(cursoId) {
        return await InscriptoLocal.find({ cursoId, cuil: { $in: [null, ''] } }).lean();
    }

    async contarIncompletosPorCursoId(cursoId) {
        return await InscriptoLocal.countDocuments({ cursoId, cuil: { $in: [null, ''] } });
    }

    async getPorCursoId(cursoId) {
        try {
            const inscripciones = await InscriptoLocal.find({ cursoId }).lean();
            return inscripciones;
        } catch (error) {
            console.error('Error en InscriptoLocalRepo.getIdsPorCurso:', error.message);
            throw error;
        }
    }

    async buscarPorDniONombre({ dni, apellido, nombres } = {}) {
        try {
            const filtro = {};
            if (dni) filtro.dni = dni;
            if (apellido) filtro.apellido = { $regex: apellido, $options: 'i' };
            if (nombres) filtro.nombres = { $regex: nombres, $options: 'i' };

            if (Object.keys(filtro).length === 0) return [];

            return await InscriptoLocal.find(filtro)
                .sort({ apellido: 1, nombres: 1 })
                .lean();
        } catch (error) {
            console.error('Error en InscriptoLocalRepo.buscarPorDniONombre:', error.message);
            throw error;
        }
    }

    async post(data) {
        try {
            const registro = new InscriptoLocal(data);
            return await registro.save();
        } catch (error) {
            console.error('Error en InscriptoLocalRepo.post:', error.message);
            throw error;
        }
    }

    async buscarUltimoPorDniOCuil(valor) {
        try {
            return await InscriptoLocal.findOne({ $or: [{ dni: valor }, { cuil: valor }] })
                .sort({ createdAt: -1 })
                .lean();
        } catch (error) {
            console.error('Error en InscriptoLocalRepo.buscarUltimoPorDniOCuil:', error.message);
            throw error;
        }
    }

    async existeEnCurso(cursoId, dni) {
        try {
            return await InscriptoLocal.findOne({ cursoId, dni }).lean();
        } catch (error) {
            console.error('Error en InscriptoLocalRepo.existeEnCurso:', error.message);
            throw error;
        }
    }

    async putCalificaciones(calificaciones) {
        try {
            const ops = calificaciones.map(cal => ({
                updateOne: {
                    filter: { idInscripcionOficial: cal.idInscripcionOficial },
                    update: { $set: { calificacion: cal.calificacion } }
                }
            }));
            return await InscriptoLocal.bulkWrite(ops);
        } catch (error) {
            console.error('Error en InscriptoLocalRepo.putCalificaciones:', error.message);
            throw error;
        }
    }
}

module.exports = new InscriptoLocalRepo();