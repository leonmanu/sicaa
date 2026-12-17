// Agenda del panel de la institución: los encuentros de un día, más el día anterior y el
// siguiente que tengan actividad (no "ayer" y "mañana": un lunes conviene ver el viernes).
const mongoose = require('mongoose');
const CursoLocal = require('../models/CursoLocal');
const Encuentro = require('../models/Encuentro');
require('../models/Cargo');
require('../models/Area');
const { fechaDiaArg, fechaHoraArg } = require('./ofertaAbcService');

// Ventana en la que se buscan días con actividad. Amplia para cruzar el receso de verano
// (de diciembre a febrero hay más de dos meses sin encuentros).
const VENTANA_DIAS = 120;
const DIA_MS = 24 * 3600 * 1000;

const FORMATOS = { '1': 'Sin definir', '2': 'Presencial', '3': 'Virtual', '5': 'Combinado' };

// Abreviaturas de dispositivo para las vistas compactas (el nombre completo va en el title).
const SIGLAS_DISPOSITIVO = {
    'Taller en Servicio': 'TS',
    'Taller Fuera de Servicio': 'TFS',
    'Seminario': 'SEM',
    'Extensión CIIE': 'EXT',
    'MADP + Ateneo': 'MADP'
};
const siglaDispositivo = (d) => SIGLAS_DISPOSITIVO[d] || d || '';

const hoyArg = () => fechaHoraArg(new Date()).slice(0, 10);

const esDiaValido = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !isNaN(new Date(`${s}T12:00:00Z`));

// Modalidad de un encuentro: sale del formato del curso. En los combinados se usa la del
// encuentro solo si dice "Virtual" (el resto quedó en "Presencial" por defecto, sin cargar).
const modalidadDe = (curso, encuentro) => {
    const formato = FORMATOS[String(curso.idformato ?? '')];
    if (formato === 'Presencial' || formato === 'Virtual') return formato;
    if (encuentro.modalidad === 'Virtual') return 'Virtual';
    if (formato === 'Combinado') return 'Combinado';
    return 'Sin dato';
};

// Hora del encuentro en hora argentina. Las fechas "de solo día" (00:00 UTC) no tienen hora.
const horaDe = (fecha) => {
    const d = new Date(fecha);
    const soloDia = d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0;
    return soloDia ? '' : fechaHoraArg(d).slice(11, 16);
};

// Hora más repetida entre los encuentros de cada curso. En el alta todos los encuentros comparten
// la hora, así que sirve para completar los que quedaron guardados sin hora (solo la fecha).
const horaComunPorCurso = (encuentros) => {
    const conteo = new Map();
    for (const e of encuentros) {
        const h = horaDe(e.fecha);
        if (!h) continue;
        const id = String(e.cursoId);
        if (!conteo.has(id)) conteo.set(id, new Map());
        conteo.get(id).set(h, (conteo.get(id).get(h) || 0) + 1);
    }
    const resultado = new Map();
    conteo.forEach((horas, id) => resultado.set(id, [...horas.entries()].sort((a, b) => b[1] - a[1])[0][0]));
    return resultado;
};

const etiquetaDia = (dia, hoy) => {
    const diff = Math.round((new Date(`${dia}T12:00:00Z`) - new Date(`${hoy}T12:00:00Z`)) / DIA_MS);
    const fecha = new Intl.DateTimeFormat('es-AR', {
        timeZone: 'UTC', weekday: 'long', day: '2-digit', month: '2-digit'
    }).format(new Date(`${dia}T12:00:00Z`)).replace(/(\d{2})-(\d{2})/, '$1/$2');
    const relativo = { '-1': 'Ayer', '0': 'Hoy', '1': 'Mañana' }[String(diff)];
    return { fecha, relativo: relativo || '' };
};

const contarModalidades = (encuentros) => encuentros.reduce((acc, e) => {
    acc[e.modalidad] = (acc[e.modalidad] || 0) + 1;
    return acc;
}, {});

async function getAgenda(ciieId, diaPedido) {
    const hoy = hoyArg();
    const dia = esDiaValido(diaPedido) ? diaPedido : hoy;

    const cursos = await CursoLocal.find({ ciieId, estado: 'vinculado' })
        .select('nombrePropuesta tituloFormulario formadorAbc idformato ubicacion publicacionDrupal.sede dispositivo idOfertaOficial cantidadEncuentros cargoId')
        .populate({ path: 'cargoId', select: 'areaId', populate: { path: 'areaId', select: 'nombreCorto nombre' } })
        .lean();
    const cursosPorId = new Map(cursos.map(c => [String(c._id), c]));

    const centro = new Date(`${dia}T12:00:00-03:00`).getTime();
    const encuentros = cursos.length === 0 ? [] : await Encuentro.find({
        cursoId: { $in: cursos.map(c => c._id) },
        fecha: { $gte: new Date(centro - VENTANA_DIAS * DIA_MS), $lte: new Date(centro + VENTANA_DIAS * DIA_MS) }
    }).select('cursoId numero fecha modalidad').lean();

    // Total de encuentros por curso, para mostrar "encuentro 2 de 4".
    const totales = new Map();
    if (encuentros.length) {
        const ids = [...new Set(encuentros.map(e => String(e.cursoId)))].map(id => new mongoose.Types.ObjectId(id));
        const conteo = await Encuentro.aggregate([
            { $match: { cursoId: { $in: ids } } },
            { $group: { _id: '$cursoId', n: { $sum: 1 } } }
        ]);
        conteo.forEach(c => totales.set(String(c._id), c.n));
    }

    const horaComun = horaComunPorCurso(encuentros);
    const porDia = new Map();
    for (const e of encuentros) {
        const curso = cursosPorId.get(String(e.cursoId));
        if (!curso) continue;
        const clave = fechaDiaArg(e.fecha);
        if (!porDia.has(clave)) porDia.set(clave, []);
        porDia.get(clave).push({
            cursoId: String(curso._id),
            idOfertaOficial: curso.idOfertaOficial || '',
            nombre: curso.tituloFormulario || curso.nombrePropuesta || 'Sin nombre',
            dispositivo: curso.dispositivo || '',
            dispositivoSigla: siglaDispositivo(curso.dispositivo),
            area: curso.cargoId?.areaId?.nombreCorto || '',
            areaNombre: curso.cargoId?.areaId?.nombre || '',
            formador: curso.formadorAbc || '',
            numero: e.numero,
            total: totales.get(String(curso._id)) || curso.cantidadEncuentros || null,
            hora: horaDe(e.fecha) || horaComun.get(String(curso._id)) || '',
            modalidad: modalidadDe(curso, e),
            lugar: curso.ubicacion || curso.publicacionDrupal?.sede || ''
        });
    }
    porDia.forEach(lista => lista.sort((a, b) => (a.hora || '99').localeCompare(b.hora || '99') || a.nombre.localeCompare(b.nombre)));

    const dias = [...porDia.keys()].sort();
    const anterior = [...dias].reverse().find(d => d < dia) || null;
    const siguiente = dias.find(d => d > dia) || null;

    const armar = (d) => (d ? { dia: d, ...etiquetaDia(d, hoy), encuentros: porDia.get(d) || [] } : null);
    const actual = armar(dia);

    return {
        hoy,
        esHoy: dia === hoy,
        anterior: armar(anterior),
        actual,
        siguiente: armar(siguiente),
        resumen: contarModalidades(actual.encuentros)
    };
}

// Organización del CIIE para los formadores: los cursos con sus fechas de encuentro y cuántos
// encuentros hay cada día (para no sobrecargar un día). Trae todos los itinerarios; la vista
// filtra por itinerario y oculta los días pasados. Sin ubicación: es para que se organicen
// entre ellos. Incluye los pendientes (aún sin publicar).
async function getOrganizacion(ciieId, { cargoIdPropio } = {}) {
    const hoy = hoyArg();

    const cursos = await CursoLocal.find({ ciieId, estado: { $in: ['vinculado', 'pendiente'] } })
        .select('nombrePropuesta tituloFormulario formadorAbc idformato dispositivo estado cargoId itinerario anio')
        .populate({ path: 'cargoId', select: 'areaId', populate: { path: 'areaId', select: 'nombreCorto nombre' } })
        .lean();
    if (cursos.length === 0) return { hoy, cursos: [], cargaPorDia: {}, itinerarios: [] };

    const encuentros = await Encuentro.find({ cursoId: { $in: cursos.map(c => c._id) } })
        .select('cursoId numero fecha modalidad').sort({ fecha: 1 }).lean();

    const totales = new Map((await Encuentro.aggregate([
        { $match: { cursoId: { $in: cursos.map(c => c._id) } } },
        { $group: { _id: '$cursoId', n: { $sum: 1 } } }
    ])).map(t => [String(t._id), t.n]));

    const horaComun = horaComunPorCurso(encuentros);
    const porCurso = new Map();
    const cargaPorDia = {};
    for (const e of encuentros) {
        const dia = fechaDiaArg(e.fecha);
        cargaPorDia[dia] = (cargaPorDia[dia] || 0) + 1;
        const id = String(e.cursoId);
        if (!porCurso.has(id)) porCurso.set(id, []);
        porCurso.get(id).push({ dia, pasado: dia < hoy, hora: horaDe(e.fecha) || horaComun.get(id) || '', numero: e.numero, virtual: e.modalidad === 'Virtual' });
    }

    const lista = cursos
        .filter(c => porCurso.has(String(c._id)))
        .map(c => {
            const fechas = porCurso.get(String(c._id));
            return {
                cursoId: String(c._id),
                nombre: c.tituloFormulario || c.nombrePropuesta || 'Sin nombre',
                area: c.cargoId?.areaId?.nombreCorto || '',
                areaNombre: c.cargoId?.areaId?.nombre || '',
                formador: c.formadorAbc || '',
                dispositivo: c.dispositivo || '',
                dispositivoSigla: siglaDispositivo(c.dispositivo),
                modalidad: modalidadDe(c, {}),
                pendiente: c.estado === 'pendiente',
                propio: !!cargoIdPropio && String(c.cargoId?._id || c.cargoId) === String(cargoIdPropio),
                itinerario: c.itinerario ?? null,
                anio: c.anio ?? null,
                total: totales.get(String(c._id)) || fechas.length,
                fechas
            };
        })
        .sort((a, b) => a.fechas[0].dia.localeCompare(b.fechas[0].dia)
            || (a.fechas[0].hora || '99').localeCompare(b.fechas[0].hora || '99')
            || a.nombre.localeCompare(b.nombre));

    // Itinerarios presentes, del último al primero (el primero es el que se muestra de entrada).
    const claves = new Map();
    lista.forEach(c => {
        const clave = `${c.anio ?? ''}-${c.itinerario ?? ''}`;
        if (!claves.has(clave)) claves.set(clave, { clave, anio: c.anio, itinerario: c.itinerario, cursos: 0 });
        claves.get(clave).cursos += 1;
    });
    const itinerarios = [...claves.values()].sort((a, b) =>
        ((b.anio ?? -1) - (a.anio ?? -1)) || ((b.itinerario ?? -1) - (a.itinerario ?? -1)));

    return { hoy, cursos: lista, cargaPorDia, itinerarios };
}

module.exports = { getAgenda, getOrganizacion, modalidadDe, horaDe, siglaDispositivo };
