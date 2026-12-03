/**
 * «No apto: póliza de seguro vencida» QUE DICE DÓNDE SE CORRIGE (3-dic-2026,
 * API 0.0.156).
 *
 * Reporte de la oficina con la ficha del XA-VGV: «aquí aparece como no apto
 * pero más abajo en la sección del seguro se modificó desde hace un mes».
 * El seguro de un avión vive en DOS lugares de la ficha y solo se renovó uno:
 *  - «Permisos y licencias» (`vencimiento`, tipo «Seguro», crítico): se
 *    actualizó el 12-nov a 24/10/2027;
 *  - la tarjeta «Seguros» (`aeronave_seguro`, la póliza con su vigencia):
 *    siguió en 25/10/2026 hasta el 1-dic.
 * El semáforo lee los DOS (suman, no se pisan) y la razón decía solo «Póliza
 * de seguro vencida (2026-10-25)»: no decía cuál de los dos ni a dónde ir, y
 * el avión estuvo «No apto» cinco semanas con el seguro vigente.
 *
 * La REGLA no cambia (una póliza vencida sigue dejando «No apto»: es un
 * semáforo de seguridad). Cambia el TEXTO: dice la tarjeta donde se corrige
 * y, cuando el documento de «Permisos y licencias» ya trae una fecha
 * vigente, que lo que falta es la póliza. Fecha en DD/MM/AAAA (invariante
 * 120). Fuente única: la usan la ficha (`metrics`) y la lista (`aptitudBulk`).
 */

const normalizar = (s: string): string =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

/**
 * ¿Ese tipo de documento de «Permisos y licencias» es EL seguro del avión?
 * «Seguro», «Seguro de la aeronave», «Póliza de seguro» sí; «VoBo 2 Prima
 * poliza AFAC» no (es otro trámite que solo menciona la póliza).
 */
export function esDocumentoSeguro(nombre: unknown): boolean {
  if (typeof nombre !== 'string') return false;
  const n = normalizar(nombre);
  return (
    n === 'seguro' ||
    n.startsWith('seguro ') ||
    n === 'poliza de seguro' ||
    n.startsWith('poliza de seguro ')
  );
}

/** «2026-10-25» ⇒ «25/10/2026» (fecha sin hora; otra cosa, tal cual). */
export function fechaDiaMesAnio(fecha: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(fecha);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : fecha;
}

/**
 * La razón del semáforo. `documentoSeguroVence` = la vigencia más lejana del
 * documento «Seguro» de ese avión en «Permisos y licencias» (null si no hay
 * o no se pudo leer: entonces no se afirma nada de él).
 */
export function razonPolizaVencida(o: {
  vigenteHasta: string;
  hoy: string;
  documentoSeguroVence?: string | null;
}): string {
  const vencio = fechaDiaMesAnio(o.vigenteHasta);
  const doc = o.documentoSeguroVence;
  if (typeof doc === 'string' && doc >= o.hoy && doc > o.vigenteHasta) {
    return (
      `Póliza de seguro vencida el ${vencio} en la tarjeta «Seguros». ` +
      `En «Permisos y licencias» el Seguro ya vence el ${fechaDiaMesAnio(doc)}: ` +
      'falta actualizar la vigencia de la póliza en «Seguros»'
    );
  }
  return `Póliza de seguro vencida el ${vencio}: actualiza su vigencia en la tarjeta «Seguros» del avión`;
}
