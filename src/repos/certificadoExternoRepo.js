const { PdfReader } = require('pdfreader');
const sesionService = require('../services/sesionService');

class CertificadoExternoRepo {

    async getDatosAdministrativosPdf(idOfertaOficial) {
        const { client } = await sesionService.contexto();
        const response = await client.post(
            'https://formacionpermanente.abc.gob.ar/inscripcion/propuestas/pdf.php',
            new URLSearchParams({
                idfechaciie: idOfertaOficial,
                ambos: 'Certificados/Actas'
            }),
            { responseType: 'arraybuffer' }
        );

        return this._extraerTextoPdf(response.data);
    }

    // Página previa que calcula, del lado del sitio oficial, qué docentes están
    // en condiciones de certificar el seminario (cruza con experiencias CIIE de
    // otros CIIE que nosotros no vemos). De ahí sacamos el "aprobados" para pdf1.php.
    async getCombinaciones(idOfertaOficial, idCursoOriginal) {
        const { client, qi } = await sesionService.contexto();
        const url = `https://formacionpermanente.abc.gob.ar/inscripcion/propuestas/combinaciones.php?id=${idOfertaOficial}&volver=misofertas.php&idcurso=${idCursoOriginal}&qi=${qi}`;
        const response = await client.get(url);
        return response.data;
    }

    // Tabla de combinaciones.php: una fila por cursante del seminario en condiciones de
    // certificar, con su estado ("Certificó" o no). idaprobados es el valor de #aprobados.
    // Fila: [idInscripcion, nombre, dni, email, estado, enlaceImpresion]
    async getPersonasCombinacion(idaprobados) {
        const { client } = await sesionService.contexto();
        const response = await client.get(
            'https://formacionpermanente.abc.gob.ar/inscripcion/propuestas/datosinsccomb.php',
            {
                params: { idaprobados, sEcho: 1, iDisplayStart: 0, iDisplayLength: 1000 },
                headers: { 'X-Requested-With': 'XMLHttpRequest' },
                timeout: 30000
            }
        );
        return response.data;
    }

    // Dispara la misma acción que el botón "Certificar" de combinaciones.php.
    async certificar(aprobados, cantcerti, idcurso) {
        const { client } = await sesionService.contexto();
        const response = await client.post(
            'https://formacionpermanente.abc.gob.ar/inscripcion/propuestas/certificar.php',
            new URLSearchParams({ aprobados, cantcerti, idcurso })
        );
        return response.data;
    }

    async getDatosAdministrativosPdfSeminario(idaprobados, idOfertaOficial) {
        const { client } = await sesionService.contexto();
        const response = await client.post(
            `https://formacionpermanente.abc.gob.ar/inscripcion/propuestas/pdf1.php?idaprobados=${encodeURIComponent(idaprobados)}`,
            new URLSearchParams({
                aprobados: idaprobados,
                idfechaciie: idOfertaOficial,
                ambos: 'Certificados/Actas'
            }),
            { responseType: 'arraybuffer' }
        );

        const datos = await this._extraerTextoPdf(response.data);
        console.log('respuestas: ', datos);
        return datos;
    }

    _extraerTextoPdf(data) {
        const buffer = Buffer.from(data);

        return new Promise((resolve, reject) => {
            const textoCompleto = [];
            new PdfReader().parseBuffer(buffer, (err, item) => {
                if (err) return reject(err);
                if (!item) return resolve(textoCompleto.join(' '));
                if (item.text) textoCompleto.push(item.text);
            });
        });
    }
}

module.exports = new CertificadoExternoRepo();
