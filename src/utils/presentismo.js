// Regla de presentismo: para aprobar hay que tener al menos el 80 % de asistencia
// sobre el total de encuentros del curso, sea cual sea el dispositivo.
//
// "Sin posibilidad" = aunque esté presente en todo lo que falta, ya no llega al mínimo.
// Desde ese momento no se le puede poner Presente y su calificación pasa a Ausente.

const PORCENTAJE_MINIMO = 80;

// Total de encuentros del curso: los planificados (cantidadEncuentros), o los creados
// si hay más. Se usa el planificado porque al principio del curso no están todos creados,
// y contar solo los creados bloquearía de más (1 falta sobre 2 encuentros = 50 %).
function totalEncuentros(curso, encuentros = []) {
    return Math.max(Number(curso?.cantidadEncuentros) || 0, encuentros.length);
}

// Cuentas en enteros: 0.8 * 15 en coma flotante da 12.000000000000002 y redondearía mal.
function minimoPresentes(total) {
    return Math.ceil((total * PORCENTAJE_MINIMO) / 100);
}

// Estado de presentismo de un inscripto.
// excluirEncuentroId: no cuenta la falta de ese encuentro (sirve para saber si
// ponerle Presente ahí todavía le serviría para llegar al mínimo).
function evaluar(inscripto, encuentros = [], total, excluirEncuentroId = null) {
    const ids = new Set(encuentros.map(e => String(e._id)));
    const excluir = excluirEncuentroId != null ? String(excluirEncuentroId) : null;

    let presentes = 0;
    let ausentes = 0;
    for (const reg of inscripto?.asistencia || []) {
        const id = String(reg.encuentroId);
        if (!ids.has(id) || id === excluir) continue;
        if (reg.estado === 'Presente') presentes += 1;
        if (reg.estado === 'Ausente') ausentes += 1;
    }

    const minimo = minimoPresentes(total);
    return {
        total,
        minimo,
        faltasPermitidas: Math.max(total - minimo, 0),
        presentes,
        ausentes,
        porcentaje: total > 0 ? Math.round((presentes / total) * 100) : 0,
        sinPosibilidad: total > 0 && (total - ausentes) < minimo
    };
}

module.exports = { PORCENTAJE_MINIMO, totalEncuentros, minimoPresentes, evaluar };
