/**
 * «¿DUPLICADO?»: CON CUÁL GASTO SE PARECE (3-dic-2026, API 0.0.157).
 *
 * Pedido de la oficina resolviendo el pre-cierre («Posibles gastos duplicados
 * sin resolver», 72 por revisar): «¿hay manera de que nos salga con cuál
 * gasto lo está relacionando? Así es más fácil compararlos y, si sí está
 * duplicado, ver cuál es el correcto».
 *
 * `gasto.duplicado_sospechado` es SOLO una bandera que se enciende al
 * capturar (`looksLikeDuplicate`): no guarda con quién chocó. Además solo la
 * lleva el que se capturó DESPUÉS: su pareja no sale marcada, así que en la
 * lista no había forma de saber cuál era. Aquí se vuelve a aplicar la MISMA
 * regla al leer, para decir con cuáles se parece HOY (la pareja pudo
 * borrarse o corregirse desde entonces: entonces la lista sale vacía y eso
 * también es información).
 *
 * PURO: sin BD. El servicio lee el universo en UNA consulta por página
 * (`ExpensesService.anexarParecidos`) y decide aquí. Nunca borra, liga ni
 * apaga la bandera: solo informa a quien revisa.
 */

/** Ventana de la regla con proveedor (diseño funcional): ±7 días. */
export const DUP_DIAS_CON_PROVEEDOR = 7;
/** Sin proveedor (capturas de la app): misma categoría, ±3 días. */
export const DUP_DIAS_SIN_PROVEEDOR = 3;
/** Cuántos parecidos viajan por gasto (el total va aparte). */
export const PARECIDOS_MAX = 5;
/** Largo máximo de la nota que viaja en la ficha. */
const NOTA_MAX = 140;

export type MotivoParecido = 'MISMO_PROVEEDOR' | 'MISMA_CATEGORIA';

/** Lo que la regla mira de un gasto. */
export interface GastoComparable {
  id?: unknown;
  monto?: unknown;
  moneda?: unknown;
  fecha_gasto?: unknown;
  proveedor_id?: unknown;
  categoria?: unknown;
  created_at?: unknown;
}

/** La ficha del parecido tal como viaja al panel. */
export interface GastoParecido {
  id: string;
  fecha_gasto: string | null;
  monto: number;
  moneda: string | null;
  categoria: string | null;
  medio_pago: string | null;
  tarjeta_terminacion: string | null;
  proveedor: string | null;
  lugar: string | null;
  /** Primera línea de las notas, recortada. */
  nota: string | null;
  matricula: string | null;
  vuelo_id: string | null;
  vuelo_folio: number | null;
  capturado_por: string | null;
  /** `capturado_en` (sello de la app) o, sin él, `created_at`. */
  capturado_en: string | null;
  origen: string | null;
  conciliado: boolean;
  /** El parecido TAMBIÉN está marcado como posible duplicado. */
  duplicado_sospechado: boolean;
  estatus_comprobante: string | null;
  /** Ruta de la foto del comprobante (el panel la firma para compararlas). */
  foto_url: string | null;
  folio_ticket: string | null;
  motivo: MotivoParecido;
  /** Días del parecido respecto al gasto marcado (−2 = dos días antes). */
  dias: number;
}

const texto = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() ? v.trim() : null;

const diaDe = (v: unknown): string | null =>
  typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null;

const centavos = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
};

const epochDia = (dia: string): number =>
  Date.UTC(
    Number(dia.slice(0, 4)),
    Number(dia.slice(5, 7)) - 1,
    Number(dia.slice(8, 10)),
  );

/** Días de `b` respecto a `a` (fechas `YYYY-MM-DD`); null si alguna no lo es. */
export function diasEntre(a: unknown, b: unknown): number | null {
  const da = diaDe(a);
  const db = diaDe(b);
  if (!da || !db) return null;
  return Math.round((epochDia(db) - epochDia(da)) / 86_400_000);
}

/** `YYYY-MM-DD` ± n días. */
export function sumarDias(dia: string, n: number): string {
  return new Date(epochDia(dia) + n * 86_400_000).toISOString().slice(0, 10);
}

/**
 * ¿`otro` es un gasto con el que la regla del alta habría marcado a `g`?
 * Misma moneda y mismo monto (al centavo) y:
 *  - mismo proveedor, a ±7 días ⇒ `MISMO_PROVEEDOR`;
 *  - misma categoría, a ±3 días, cuando ALGUNO de los dos no tiene proveedor
 *    ⇒ `MISMA_CATEGORIA` (la regla de las capturas de la app; cubre también
 *    al que la oficina le puso proveedor después de capturarlo).
 * Dos gastos con proveedores DISTINTOS no son parecidos aunque compartan
 * categoría y monto: el alta tampoco los habría marcado.
 */
export function motivoParecido(
  g: GastoComparable,
  otro: GastoComparable,
): MotivoParecido | null {
  const idG = texto(g.id);
  const idO = texto(otro.id);
  if (!idG || !idO || idG === idO) return null;
  if (!texto(g.moneda) || g.moneda !== otro.moneda) return null;
  const cg = centavos(g.monto);
  if (cg === null || cg !== centavos(otro.monto)) return null;
  const d = diasEntre(g.fecha_gasto, otro.fecha_gasto);
  if (d === null) return null;
  const dias = Math.abs(d);
  const provG = texto(g.proveedor_id);
  const provO = texto(otro.proveedor_id);
  if (provG && provG === provO) {
    return dias <= DUP_DIAS_CON_PROVEEDOR ? 'MISMO_PROVEEDOR' : null;
  }
  if (provG && provO) return null;
  const catG = texto(g.categoria);
  if (catG && catG === otro.categoria && dias <= DUP_DIAS_SIN_PROVEEDOR) {
    return 'MISMA_CATEGORIA';
  }
  return null;
}

const nombreDe = (rel: unknown, campo: string): string | null => {
  const r = Array.isArray(rel) ? (rel as unknown[])[0] : rel;
  if (!r || typeof r !== 'object') return null;
  return texto((r as Record<string, unknown>)[campo]);
};

const primeraLinea = (notas: unknown): string | null => {
  const t = texto(notas);
  if (!t) return null;
  const linea = t.split(/\r?\n/)[0].trim();
  if (!linea) return null;
  return linea.length > NOTA_MAX ? `${linea.slice(0, NOTA_MAX - 1)}…` : linea;
};

/** La ficha que viaja: lo necesario para comparar sin abrir el otro gasto. */
export function fichaParecido(
  g: GastoComparable,
  otro: Record<string, unknown>,
  motivo: MotivoParecido,
): GastoParecido {
  const vuelo = Array.isArray(otro.vuelo)
    ? (otro.vuelo as unknown[])[0]
    : otro.vuelo;
  const folio =
    vuelo && typeof vuelo === 'object'
      ? Number((vuelo as Record<string, unknown>).folio)
      : NaN;
  return {
    id: String(otro.id),
    fecha_gasto: diaDe(otro.fecha_gasto),
    monto: (centavos(otro.monto) ?? 0) / 100,
    moneda: texto(otro.moneda),
    categoria: texto(otro.categoria),
    medio_pago: texto(otro.medio_pago),
    tarjeta_terminacion: texto(otro.tarjeta_terminacion),
    proveedor: nombreDe(otro.proveedor, 'nombre'),
    lugar: texto(otro.lugar),
    nota: primeraLinea(otro.notas),
    matricula: nombreDe(otro.aeronave, 'matricula'),
    vuelo_id: texto(otro.vuelo_id),
    vuelo_folio: Number.isFinite(folio) && folio > 0 ? folio : null,
    capturado_por: nombreDe(otro.captura, 'nombre'),
    capturado_en: texto(otro.capturado_en) ?? texto(otro.created_at),
    origen: texto(otro.origen),
    conciliado: otro.conciliado === true,
    duplicado_sospechado: otro.duplicado_sospechado === true,
    estatus_comprobante: texto(otro.estatus_comprobante),
    foto_url: texto(otro.foto_url),
    folio_ticket: texto(otro.folio_ticket),
    motivo,
    dias: diasEntre(g.fecha_gasto, otro.fecha_gasto) ?? 0,
  };
}

const instante = (v: unknown): number => {
  const t = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : 0;
};

/**
 * Los parecidos de `g` dentro del `universo`, del más probable al menos: el
 * más cercano en fecha, luego el capturado más cerca en el tiempo (dos
 * personas subiendo el mismo ticket), luego por id (orden estable). Viajan
 * hasta `PARECIDOS_MAX`; `total` es cuántos hay en realidad.
 */
export function parecidosDe(
  g: GastoComparable,
  universo: ReadonlyArray<Record<string, unknown>>,
): { parecidos: GastoParecido[]; total: number } {
  const base = instante(g.created_at);
  const hallados: Array<{ ficha: GastoParecido; captura: number }> = [];
  const vistos = new Set<string>();
  for (const otro of universo) {
    const motivo = motivoParecido(g, otro);
    if (!motivo) continue;
    const id = String(otro.id);
    if (vistos.has(id)) continue;
    vistos.add(id);
    hallados.push({
      ficha: fichaParecido(g, otro, motivo),
      captura: Math.abs(instante(otro.created_at) - base),
    });
  }
  hallados.sort(
    (a, b) =>
      Math.abs(a.ficha.dias) - Math.abs(b.ficha.dias) ||
      a.captura - b.captura ||
      (a.ficha.id < b.ficha.id ? -1 : a.ficha.id > b.ficha.id ? 1 : 0),
  );
  return {
    parecidos: hallados.slice(0, PARECIDOS_MAX).map((h) => h.ficha),
    total: hallados.length,
  };
}

/**
 * Qué leer para resolver los parecidos de una página: los montos de los
 * marcados y el rango de fechas que la regla puede alcanzar. null si no hay
 * nada que leer (ningún marcado con monto y fecha legibles).
 */
export function rangoDeLectura(
  marcados: ReadonlyArray<GastoComparable>,
): { montos: number[]; desde: string; hasta: string } | null {
  const montos = new Set<number>();
  const dias: string[] = [];
  for (const g of marcados) {
    const c = centavos(g.monto);
    const d = diaDe(g.fecha_gasto);
    if (c === null || !d) continue;
    montos.add(c / 100);
    dias.push(d);
  }
  if (montos.size === 0 || dias.length === 0) return null;
  dias.sort();
  return {
    montos: [...montos].sort((a, b) => a - b),
    desde: sumarDias(dias[0], -DUP_DIAS_CON_PROVEEDOR),
    hasta: sumarDias(dias[dias.length - 1], DUP_DIAS_CON_PROVEEDOR),
  };
}
