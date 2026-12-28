/**
 * Saldo de caja chica — FUENTE ÚNICA (5-sep-2026).
 *
 * Todo lector del dinero de un fondo de caja chica (detalle del panel,
 * lista de fondos, `/caja-chica/me` de la app, el historial del piloto en
 * `/me/caja-chica/movimientos` y la alerta de caja en negativo) pasa por
 * estas funciones puras. Antes la fórmula vivía repetida en el servicio y en
 * `alerts.service` — un cambio en una y no en la otra daba saldos distintos
 * para el mismo fondo.
 *
 * Modelo: el fondo NO tiene columna de saldo. Se deriva de
 *   Σ efecto(movimiento de caja) − Σ gasto en EFECTIVO del dueño (misma moneda)
 * donde REPOSICION y AJUSTE conservan su signo y REINTEGRO resta.
 *  · Caja clásica: ese número es lo DISPONIBLE (negativo = sobregiro).
 *  · Caja ACUMULADA (`es_acumulada`, pedido 6-ago-2026): el mismo número con
 *    el signo invertido es lo POR REPONER — sube con cada gasto y la
 *    reposición lo regresa a cero.
 *
 * GASTOS «POR PAGAR» (19-oct-2026, invariante 93): qué EFECTIVO entra a esa
 * suma lo decide `efectivoQueCuentaEnCaja` (abajo), la MISMA regla para el
 * libro, «Mi caja», la lista de fondos y la alerta de caja en negativo.
 */
import {
  porPagarVigente,
  type FilaEstadoPago,
} from '../modules/expenses/por-pagar.util';

export type MovimientoCajaLike = { tipo: string; monto: number | string };
export type GastoCajaLike = { monto: number | string };

export const TIPO_REPOSICION = 'REPOSICION';
export const TIPO_REINTEGRO = 'REINTEGRO';
export const TIPO_AJUSTE = 'AJUSTE';
/** Tipo sintético de un gasto en efectivo dentro del historial unificado. */
export const TIPO_GASTO_CAJA = 'GASTO';
/**
 * Tipo sintético del renglón «cambió el monto del fondo» (23-dic-2026,
 * invariante 155): NO mueve efectivo (monto 0); mueve lo POR REPONER, porque
 * desde ahí el fondo a rellenar es otro.
 */
export const TIPO_CAMBIO_FONDO = 'CAMBIO_FONDO';

/** Etiqueta es-MX de cada tipo del historial (misma tabla que el panel). */
export const CONCEPTO_CAJA: Record<string, string> = {
  [TIPO_REPOSICION]: 'Reposición',
  [TIPO_REINTEGRO]: 'Reintegro a dirección',
  [TIPO_AJUSTE]: 'Ajuste',
  [TIPO_GASTO_CAJA]: 'Gasto en efectivo',
  [TIPO_CAMBIO_FONDO]: 'Cambio de fondo',
};

/** Motivos de la bitácora del fondo (`caja_chica_fondo_cambio.motivo`). */
export const MOTIVO_CAMBIO_MONTO = 'CAMBIO_MONTO';
export const MOTIVO_CIERRE = 'CIERRE';
export const MOTIVO_REAPERTURA = 'REAPERTURA';

/** Monto nominal (> 0) de un valor crudo de la base, o null. */
function nominalDe(v: unknown): number | null {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? round2(n) : null;
}

/**
 * Cuánto cambió el fondo en un renglón CAMBIO_MONTO (nuevo − anterior; un
 * lado sin monto cuenta 0). Positivo = aumento.
 */
export function deltaCambioFondo(c: {
  fondo_anterior?: unknown;
  fondo_nuevo?: unknown;
}): number {
  return round2(
    (nominalDe(c.fondo_nuevo) ?? 0) - (nominalDe(c.fondo_anterior) ?? 0),
  );
}

/** «Aumento de fondo» / «Reducción de fondo» / «Fondo asignado» / «Fondo sin monto fijo». */
export function etiquetaCambioFondo(c: {
  fondo_anterior?: unknown;
  fondo_nuevo?: unknown;
}): string {
  const antes = nominalDe(c.fondo_anterior);
  const nuevo = nominalDe(c.fondo_nuevo);
  if (antes == null && nuevo != null) return 'Fondo asignado';
  if (antes != null && nuevo == null) return 'Fondo sin monto fijo';
  return deltaCambioFondo(c) < 0 ? 'Reducción de fondo' : 'Aumento de fondo';
}

/**
 * Etiqueta del AJUSTE que nació de un cambio de fondo o de un cierre
 * (`caja_chica_movimiento.cambio_fondo_id`), según en qué caja se lee:
 *  · en la caja que cambió: el efectivo ENTRA (aumento) o SALE (reducción,
 *    cierre);
 *  · en su caja madre (el espejo) es al revés: sale lo que entrega y entra
 *    lo que le devuelven.
 */
export function etiquetaAjusteDeFondo(
  motivo: string | null | undefined,
  monto: number,
  esEspejo: boolean,
): string {
  if (motivo === MOTIVO_CIERRE) return 'Devolución por cierre de caja';
  const aumento = esEspejo ? monto < 0 : monto > 0;
  if (aumento) {
    return esEspejo
      ? 'Entrega por aumento de fondo'
      : 'Entrega del aumento de fondo';
  }
  return 'Devolución por reducción de fondo';
}

export function round2(n: number, decimals = 2): number {
  const f = 10 ** decimals;
  return Math.round((n + Number.EPSILON) * f) / f;
}

/** Efecto con signo de un movimiento de caja. AJUSTE conserva su signo. */
export function efectoMovimientoCaja(m: MovimientoCajaLike): number {
  const monto = Number(m.monto);
  return m.tipo === TIPO_REINTEGRO ? -monto : monto;
}

/**
 * Saldo del fondo. Clásico: lo entregado menos lo gastado. ACUMULADO: el
 * mismo cálculo con el signo invertido (= lo POR REPONER). Una sola fórmula
 * para que jamás diverjan.
 */
export function saldoCaja(
  movs: MovimientoCajaLike[],
  efectivo: GastoCajaLike[],
  esAcumulada = false,
): number {
  const movTotal = movs.reduce((s, m) => s + efectoMovimientoCaja(m), 0);
  const efectivoTotal = efectivo.reduce((s, g) => s + Number(g.monto), 0);
  const saldo = round2(movTotal - efectivoTotal);
  return esAcumulada ? round2(-saldo) : saldo;
}

/**
 * GASTOS «POR PAGAR» (19-oct-2026, invariante 93; revisión P13 del
 * 19-oct-2026) — FUENTE ÚNICA de «¿este gasto EFECTIVO ya salió de la
 * caja?». Un por pagar VIGENTE (estado ≠ PAGADO: `porPagarVigente`, la regla
 * de `expenses/por-pagar.util`, nunca recalculada aquí) todavía no: no es del
 * libro (saldo, por reponer, reposición) ni de la alerta de caja en negativo;
 * entra con su fecha real al marcarse pagado. `conPorPagar` = la sonda de la
 * migración (`porPagarDisponible`): sin ella NADA se filtra (el 0.0.94 byte a
 * byte). Sin gastos por pagar devuelve los MISMOS gastos en el MISMO orden.
 */
export function efectivoQueCuentaEnCaja<T extends object>(
  gastos: ReadonlyArray<T>,
  hoy: string,
  conPorPagar: boolean,
): T[] {
  if (!conPorPagar) return [...gastos];
  return gastos.filter((g) => !porPagarVigente(g as FilaEstadoPago, hoy));
}

/**
 * El complemento de `efectivoQueCuentaEnCaja`: los EFECTIVO por pagar
 * vigentes (aún fuera de la caja; la lista ADITIVA `por_pagar`). Sin la
 * migración, ninguno.
 */
export function efectivoPorPagarDeCaja<T extends object>(
  gastos: ReadonlyArray<T>,
  hoy: string,
  conPorPagar: boolean,
): T[] {
  if (!conPorPagar) return [];
  return gastos.filter((g) => porPagarVigente(g as FilaEstadoPago, hoy));
}

export interface OpcionesFondoCaja {
  esAcumulada: boolean;
  /** Monto nominal del fondo (null/0 = sin nominal). */
  montoFondo: number | string | null | undefined;
}

/**
 * Lo POR REPONER (siempre ≥ 0) dado el saldo CRUDO del libro (Σ movimientos
 * con signo − Σ gastos, mismo signo que el historial del panel) y lo
 * entregado acumulado hasta ese punto:
 *  · Caja ACUMULADA: el libro va en negativo con cada gasto y la reposición
 *    lo regresa a 0 → por reponer = −saldo (0 si la reposición sobró).
 *  · Caja clásica CON monto nominal y con entregas ya registradas: fondo
 *    nominal − saldo (la card "Por reponer" del panel: a cuánto hay que
 *    volver a llenar el fondo).
 *  · Caja clásica sin nominal, o antes de la primera entrega (fondo nominal
 *    que la oficina nunca capturó como reposición — caso VISITANTE): solo lo
 *    que está en sobregiro (−saldo), que es lo que la persona puso de su
 *    bolsa. Sin esta regla, un gasto de $500 antes de la primera entrega
 *    de un fondo de $6,000 diría "por reponer $6,500".
 */
export function porReponerCaja(
  saldoCrudo: number,
  entregado: number,
  opts: OpcionesFondoCaja,
): number {
  const sobregiro = Math.max(0, round2(-saldoCrudo));
  if (opts.esAcumulada) return sobregiro;
  const nominal = Number(opts.montoFondo ?? 0);
  if (Number.isFinite(nominal) && nominal > 0 && entregado > 0) {
    return Math.max(0, round2(nominal - saldoCrudo));
  }
  return sobregiro;
}

export interface EntradaHistorialCaja {
  /** Fecha de pared YYYY-MM-DD (columnas `date`: día Cancún). */
  fecha: string;
  /**
   * 'caja' = fila de caja_chica_movimiento; 'gasto' = gasto en EFECTIVO;
   * 'fondo' = renglón de la bitácora «cambió el monto del fondo» (monto 0:
   * no mueve efectivo, mueve lo por reponer; 23-dic-2026, invariante 155).
   */
  origen: 'caja' | 'gasto' | 'fondo';
  /** Con signo: gasto negativo; reposición positiva; reintegro negativo. */
  monto: number;
  /** Desempate dentro del mismo día (ISO). */
  created_at: string;
  /** Solo `origen: 'fondo'`: el monto del fondo ANTES del cambio. */
  fondo_anterior?: number | string | null;
  /** Solo `origen: 'fondo'`: el monto del fondo DESPUÉS del cambio. */
  fondo_nuevo?: number | string | null;
}

export type EntradaConSaldo<T extends EntradaHistorialCaja> = T & {
  /** Saldo crudo del libro tras esta entrada (mismo signo que el panel). */
  saldo: number;
  /** Lo POR REPONER tras esta entrada (≥ 0; 0 tras una reposición completa). */
  por_reponer: number;
  /**
   * Monto del fondo VIGENTE en este renglón. Solo viaja cuando el libro trae
   * algún cambio de fondo (sin bitácora, el renglón es el de siempre).
   */
  fondo_vigente?: number | null;
};

/**
 * Orden cronológico del libro: fecha asc; en el MISMO día, ORDEN DE CAPTURA
 * (`created_at` asc) — y solo a sello igual, el gasto antes que el
 * movimiento de caja.
 *
 * Hasta el 26-oct-2026 los gastos del día D iban SIEMPRE antes que una
 * reposición fechada D («la reposición del día salda los gastos del día»).
 * Caso real (Mary Cruz, 13-oct-2026): registró la reposición «del 28-sep al
 * 12-oct» con fecha 13-oct y DESPUÉS capturó dos gastos del 13-oct; el libro
 * los metía debajo de la reposición (como si los hubiera cubierto) y el
 * Excel «Por reponer» arrancaba el 14-oct: nadie los reponía. Lo que una
 * reposición cubre es lo que YA estaba capturado cuando se registró — el
 * mismo universo del Excel «Por reponer hoy» con el que la oficina decide
 * el monto —, así que el mismo día decide la captura. Es la MISMA regla del
 * candado `GASTO_EN_REPOSICION` (`saldadoPorReposicion`).
 */
export function compararEntradasCaja(
  a: EntradaHistorialCaja,
  b: EntradaHistorialCaja,
): number {
  if (a.fecha !== b.fecha) return a.fecha < b.fecha ? -1 : 1;
  if (a.created_at !== b.created_at) {
    return a.created_at < b.created_at ? -1 : 1;
  }
  const ra = a.origen === 'gasto' ? 0 : 1;
  const rb = b.origen === 'gasto' ? 0 : 1;
  return ra - rb;
}

/**
 * ¿La reposición SALDÓ esta entrada (= la entrada va ANTES de la reposición
 * en el libro)? La MISMA regla que `compararEntradasCaja`, para el candado
 * `GASTO_EN_REPOSICION` de `expenses.assertOwnEnVentana`: fecha anterior ⇒
 * sí; posterior ⇒ no; el MISMO día decide el orden de captura (capturado
 * antes o al mismo tiempo que se registró la reposición ⇒ sí). Sin sello de
 * captura en alguno de los dos (filas legadas) el mismo día cuenta como
 * saldado, que era la regla anterior.
 */
export function saldadoPorReposicion(
  entrada: { fecha: string; created_at?: string | null },
  reposicion: { fecha: string; created_at?: string | null },
): boolean {
  if (entrada.fecha !== reposicion.fecha) {
    return entrada.fecha < reposicion.fecha;
  }
  if (!entrada.created_at || !reposicion.created_at) return true;
  return entrada.created_at <= reposicion.created_at;
}

/**
 * Historial con saldo corrido (ASCENDENTE): ordena el libro y calcula, tras
 * cada entrada, el saldo crudo (`saldo`, mismo signo que el panel) y lo por
 * reponer (`por_reponer`, positivo — la app lo pinta como el acumulado que
 * regresa a $0 en la reposición). El saldo SIEMPRE se calcula sobre el libro
 * completo: quien quiera una ventana de fechas recorta DESPUÉS.
 *
 * FONDO VIGENTE POR RENGLÓN (23-dic-2026, invariante 155). Hasta el 0.0.161
 * TODO el historial se calculaba con el monto del fondo de HOY: subir un
 * fondo de 5,000 a 7,000 reescribía hacia atrás lo por reponer de cada
 * renglón y el Excel de la reposición rotulaba el aumento como «por reponer
 * que venía de antes». Ahora los cambios de monto llegan como renglones
 * `origen: 'fondo'` (monto 0, `fondo_anterior` → `fondo_nuevo`) y cada
 * renglón usa el fondo que estaba vigente. Se ancla HACIA ATRÁS desde el
 * monto de hoy (`opts.montoFondo`): del último cambio en adelante manda el de
 * hoy —la última fila da SIEMPRE la cifra de la tarjeta— y antes de cada
 * cambio, su `fondo_anterior`. Un libro sin renglones 'fondo' sale byte a
 * byte como siempre.
 */
export function historialConSaldo<T extends EntradaHistorialCaja>(
  entries: T[],
  opts: OpcionesFondoCaja,
): EntradaConSaldo<T>[] {
  const orden = [...entries].sort(compararEntradasCaja);
  const hayCambios = orden.some((e) => e.origen === 'fondo');
  // Fondo vigente de cada renglón, de la última fila a la primera.
  const vigentes: Array<number | string | null | undefined> = [];
  if (hayCambios) {
    let vigente = opts.montoFondo;
    for (let i = orden.length - 1; i >= 0; i--) {
      vigentes[i] = vigente;
      if (orden[i].origen === 'fondo') vigente = orden[i].fondo_anterior;
    }
  }
  let corrido = 0;
  let entregado = 0;
  return orden.map((e, i) => {
    corrido = round2(corrido + e.monto);
    if (e.origen === 'caja') entregado = round2(entregado + e.monto);
    if (!hayCambios) {
      return {
        ...e,
        saldo: corrido,
        por_reponer: porReponerCaja(corrido, entregado, opts),
      };
    }
    return {
      ...e,
      saldo: corrido,
      por_reponer: porReponerCaja(corrido, entregado, {
        esAcumulada: opts.esAcumulada,
        montoFondo: vigentes[i],
      }),
      fondo_vigente: nominalDe(vigentes[i]),
    };
  });
}

export interface LecturaFondoInput {
  /** Saldo según `saldoCaja` (ya invertido si la caja es acumulada). */
  saldo: number;
  /** Monto nominal del fondo (0 = sin nominal). */
  asignado: number;
  /** Σ efecto de los movimientos de caja. */
  entregadoTotal: number;
  /** Σ gastos en EFECTIVO (misma moneda). */
  gastadoTotal: number;
  esAcumulada: boolean;
}

/**
 * Lectura amable del fondo para la persona (pedido 29-ago: "que diga lo
 * usado, lo disponible y el total asignado", no un saldo en negativo).
 * Cálculo ADITIVO sobre el mismo saldo:
 *  · Con entregas registradas: disponible = saldo (entregado − gastado) y
 *    usado = asignado − saldo (= lo por reponer).
 *  · Fondo nominal sin entregas registradas (caso típico del VISITANTE: la
 *    oficina asignó $5,000 pero no capturó la entrega): el saldo sale en
 *    negativo (−gastado); para la persona el fondo SÍ existe → usado =
 *    gastado y disponible = asignado − gastado.
 *  · Caja ACUMULADA: usado = lo por reponer (= saldo) y disponible =
 *    asignado − usado.
 */
export function lecturaFondo(p: LecturaFondoInput): {
  usado: number;
  disponible: number;
} {
  if (p.esAcumulada) {
    const usado = Math.max(0, p.saldo);
    return {
      usado,
      disponible: p.asignado > 0 ? round2(p.asignado - usado) : 0,
    };
  }
  if (p.entregadoTotal > 0) {
    return {
      disponible: p.saldo,
      usado:
        p.asignado > 0
          ? Math.max(0, round2(p.asignado - p.saldo))
          : p.gastadoTotal,
    };
  }
  return {
    usado: p.gastadoTotal,
    disponible: p.asignado > 0 ? round2(p.asignado - p.gastadoTotal) : p.saldo,
  };
}

// ================= Tramo de una REPOSICIÓN (24-sep-2026) =================
//
// Pedido del cliente: «en el apartado de caja chica, quiero ver si se puede
// al momento de reembolsar la caja de cada uno, me puede arrojar un Excel
// descargable con la información de lo que estoy reembolsando».
//
// Lo que una reposición REPONE = las entradas del libro entre la reposición
// ANTERIOR (exclusiva) y ésta (exclusiva), en el MISMO orden del historial
// (`historialConSaldo` → `compararEntradasCaja`: el mismo día decide el
// ORDEN DE CAPTURA, 27-oct-2026 — un gasto del día D capturado DESPUÉS de
// registrar la reposición de D queda pendiente; capturado antes, entra en
// ella — la misma regla del candado `GASTO_EN_REPOSICION`). Los saldos NO
// se recalculan: se leen de las cifras que el historial ya trae por fila.
// Aquí solo se RE-SUMAN las filas que se listan (columna del Excel), nunca
// un saldo paralelo.

export interface EntradaTramoLike extends EntradaHistorialCaja {
  id: string;
  tipo: string;
}

export interface TramoReposicion<T extends EntradaTramoLike> {
  /** La reposición (null = lo PENDIENTE hoy, antes de registrarla). */
  reposicion: EntradaConSaldo<T> | null;
  /** Reposición anterior (null = es la primera del fondo). */
  anterior: EntradaConSaldo<T> | null;
  /** Entradas del periodo (gastos + otros movimientos), orden del libro. */
  entradas: EntradaConSaldo<T>[];
  /** Solo los gastos en efectivo del periodo. */
  gastos: EntradaConSaldo<T>[];
  /** Reintegros / ajustes (movimientos de caja que NO son reposición). */
  otros: EntradaConSaldo<T>[];
  /** Σ de los gastos del periodo (POSITIVO). */
  total_gastos: number;
  /** Σ con signo de los otros movimientos (reintegro −, ajuste ±). */
  total_otros: number;
  /** Saldo del libro al abrir el periodo (tras la reposición anterior). */
  saldo_inicio: number;
  /** Por reponer al abrir el periodo. */
  por_reponer_inicio: number;
  /** Saldo del libro justo ANTES de la reposición (o HOY si es pendiente). */
  saldo_antes: number;
  /** Por reponer justo ANTES de la reposición (o HOY si es pendiente). */
  por_reponer_antes: number;
  /** Saldo tras la reposición (null en pendiente). */
  saldo_despues: number | null;
  /** Por reponer tras la reposición (null en pendiente). */
  por_reponer_despues: number | null;
  /** Monto de la reposición (null en pendiente). */
  monto_repuesto: number | null;
  /**
   * Repuesto − por reponer antes: > 0 se repuso DE MÁS; < 0 quedó
   * PENDIENTE; 0 cuadra. null en pendiente.
   */
  diferencia: number | null;
  /** Fechas (YYYY-MM-DD) del primer y último GASTO del periodo. */
  periodo_desde: string | null;
  periodo_hasta: string | null;
  /**
   * Cambios del monto del fondo dentro del periodo (renglones `origen:
   * 'fondo'`; 23-dic-2026, invariante 155). No son gastos ni reintegros:
   * mueven lo por reponer sin mover efectivo.
   */
  cambios_fondo: EntradaConSaldo<T>[];
  /** Σ (nuevo − anterior) de esos cambios: positivo = el fondo AUMENTÓ. */
  total_cambio_fondo: number;
  /**
   * Monto del fondo vigente al cerrar el periodo (el de la reposición o, en
   * lo pendiente, el de hoy). `undefined` = el libro no trae cambios de
   * fondo: manda el monto de hoy del fondo.
   */
  fondo_vigente?: number | null;
  /**
   * SOLO en lo pendiente AMPLIADO (`tramoPendiente`, 28-dic-2026, invariante
   * 156): las reposiciones PARCIALES que caen dentro del periodo, en el orden
   * del libro (la última es la última reposición del fondo). Ausente = tramo
   * normal: el periodo abre en la última reposición, como siempre.
   */
  reposiciones_parciales?: EntradaConSaldo<T>[];
  /** Σ de esas reposiciones parciales (POSITIVO). Ausente = tramo normal. */
  total_reposiciones_parciales?: number;
}

/**
 * Tramo que cubre una reposición — o, con `reposicionId = null`, lo que
 * está PENDIENTE hoy (desde la última reposición hasta el final del libro:
 * lo que se va a reponer). `historial` es la salida de `historialConSaldo`
 * (ASC). `null` si el id no es una REPOSICIÓN del libro.
 */
export function tramoDeReposicion<T extends EntradaTramoLike>(
  historial: EntradaConSaldo<T>[],
  reposicionId: string | null,
): TramoReposicion<T> | null {
  const esReposicion = (e: EntradaConSaldo<T>) =>
    e.origen === 'caja' && e.tipo === TIPO_REPOSICION;
  let idx = historial.length;
  if (reposicionId !== null) {
    idx = historial.findIndex((e) => esReposicion(e) && e.id === reposicionId);
    if (idx < 0) return null;
  }
  let previo = -1;
  for (let i = idx - 1; i >= 0; i--) {
    if (esReposicion(historial[i])) {
      previo = i;
      break;
    }
  }
  const entradas = historial.slice(previo + 1, idx);
  const gastos = entradas.filter((e) => e.origen === 'gasto');
  const otros = entradas.filter((e) => e.origen === 'caja');
  const anterior = previo >= 0 ? historial[previo] : null;
  const ultimaAntes = idx > 0 ? historial[idx - 1] : null;
  const reposicion = reposicionId !== null ? historial[idx] : null;
  const porReponerAntes = ultimaAntes?.por_reponer ?? 0;
  const montoRepuesto = reposicion ? round2(reposicion.monto) : null;
  const cambiosFondo = entradas.filter((e) => e.origen === 'fondo');
  // El fondo vigente al cierre del periodo lo trae el renglón de la
  // reposición o, en lo pendiente, la última fila del libro.
  const filaVigente = reposicion ?? historial[historial.length - 1] ?? null;
  return {
    reposicion,
    anterior,
    entradas,
    gastos,
    otros,
    total_gastos: round2(gastos.reduce((s, e) => s - e.monto, 0)),
    total_otros: round2(otros.reduce((s, e) => s + e.monto, 0)),
    saldo_inicio: anterior?.saldo ?? 0,
    por_reponer_inicio: anterior?.por_reponer ?? 0,
    saldo_antes: ultimaAntes?.saldo ?? 0,
    por_reponer_antes: porReponerAntes,
    saldo_despues: reposicion ? reposicion.saldo : null,
    por_reponer_despues: reposicion ? reposicion.por_reponer : null,
    monto_repuesto: montoRepuesto,
    diferencia:
      montoRepuesto !== null ? round2(montoRepuesto - porReponerAntes) : null,
    periodo_desde: gastos[0]?.fecha ?? null,
    periodo_hasta: gastos[gastos.length - 1]?.fecha ?? null,
    cambios_fondo: cambiosFondo,
    total_cambio_fondo: round2(
      cambiosFondo.reduce((s, e) => s + deltaCambioFondo(e), 0),
    ),
    ...(filaVigente && filaVigente.fondo_vigente !== undefined
      ? { fondo_vigente: filaVigente.fondo_vigente }
      : {}),
  };
}

// ============ Lo PENDIENTE tras una reposición PARCIAL (28-dic-2026) ============
//
// Caso real (caja de un piloto dado de baja, fondo de $4,000): tras la
// reposición del 25-nov la caja quedó completa; gastó $4,444 en 14 gastos y
// el 16-dic se le repusieron solo $444 («reembolso negativo»). Lo por reponer
// quedó en $4,000, pero el Excel «Por reponer» abría el periodo en la ÚLTIMA
// reposición: «0 gastos · Por reponer que venía de antes $4,000.00», sin
// decir en qué se gastaron. Palabras de la oficina: «me dice que hay que
// reponerme esos 4000 pero no me arroja los gastos en que gastó esos 4000 …
// me preguntan».
//
// Una reposición parcial NO cierra el periodo: lo que quedó pendiente son
// gastos de ANTES de ella. Cuando la última reposición dejó la caja
// incompleta (y nada después la completó), lo pendiente abre en la última
// reposición que SÍ la dejó completa, y las parciales viajan como renglones
// del periodo (ya entregadas: restan de lo por reponer).

/**
 * Tolerancia de «la caja quedó completa» tras una reposición, en la moneda
 * del fondo: la misma de $1 de los demás candados de dinero (una reposición
 * redondeada a pesos no es parcial).
 */
export const TOLERANCIA_CAJA_COMPLETA = 1;

/**
 * Lo PENDIENTE hoy, para el Excel «Por reponer». Devuelve EXACTAMENTE
 * `tramoDeReposicion(historial, null)` (el mismo objeto, sin llaves nuevas)
 * salvo en UN caso: la última reposición dejó más de
 * `TOLERANCIA_CAJA_COMPLETA` por reponer, ningún renglón posterior la
 * completó y existe una reposición ANTERIOR que sí dejó la caja completa.
 * Ahí el periodo se AMPLÍA hasta esa reposición completa:
 *  - `anterior` = la reposición completa (de ella salen `saldo_inicio` y
 *    `por_reponer_inicio`);
 *  - `entradas` = todo lo que hay después de ella, parciales incluidas;
 *  - `otros` sigue siendo «movimientos de caja que NO son reposición»;
 *  - `reposiciones_parciales` + `total_reposiciones_parciales` (aditivos).
 * Los saldos se LEEN del historial, igual que en `tramoDeReposicion`.
 *
 * El corte es SIEMPRE una REPOSICIÓN completa, nunca el inicio del libro ni
 * un ajuste: la primera entrega de un fondo no es un reembolso de gastos, y
 * así el texto «Tras la reposición del …» sigue diciendo la verdad. Sin
 * ninguna reposición completa, el tramo de siempre.
 *
 * NO es para una caja que FONDEA otras: lo por reponer de su libro incluye lo
 * asignado a sus colaboradores y ninguna reposición la deja «completa» (quien
 * llama decide; `resumenCajaMadre` usa el tramo normal).
 */
export function tramoPendiente<T extends EntradaTramoLike>(
  historial: EntradaConSaldo<T>[],
): TramoReposicion<T> {
  const base = tramoDeReposicion(historial, null)!;
  const esReposicion = (e: EntradaConSaldo<T>) =>
    e.origen === 'caja' && e.tipo === TIPO_REPOSICION;
  const completa = (e: EntradaConSaldo<T>) =>
    e.por_reponer <= TOLERANCIA_CAJA_COMPLETA;
  let ultima = -1;
  for (let i = historial.length - 1; i >= 0; i--) {
    if (esReposicion(historial[i])) {
      ultima = i;
      break;
    }
  }
  if (ultima < 0) return base;
  // ¿Quedó completa la caja con la última reposición, o con algo posterior
  // (la entrega de un aumento de fondo, un ajuste)? Entonces no hay arrastre.
  for (let i = ultima; i < historial.length; i++) {
    if (completa(historial[i])) return base;
  }
  let corte = -1;
  for (let i = ultima - 1; i >= 0; i--) {
    if (esReposicion(historial[i]) && completa(historial[i])) {
      corte = i;
      break;
    }
  }
  if (corte < 0) return base;

  const anterior = historial[corte];
  const entradas = historial.slice(corte + 1);
  const gastos = entradas.filter((e) => e.origen === 'gasto');
  const parciales = entradas.filter(esReposicion);
  const otros = entradas.filter((e) => e.origen === 'caja' && !esReposicion(e));
  const cambiosFondo = entradas.filter((e) => e.origen === 'fondo');
  return {
    ...base,
    anterior,
    entradas,
    gastos,
    otros,
    total_gastos: round2(gastos.reduce((s, e) => s - e.monto, 0)),
    total_otros: round2(otros.reduce((s, e) => s + e.monto, 0)),
    saldo_inicio: anterior.saldo,
    por_reponer_inicio: anterior.por_reponer,
    periodo_desde: gastos[0]?.fecha ?? null,
    periodo_hasta: gastos[gastos.length - 1]?.fecha ?? null,
    cambios_fondo: cambiosFondo,
    total_cambio_fondo: round2(
      cambiosFondo.reduce((s, e) => s + deltaCambioFondo(e), 0),
    ),
    reposiciones_parciales: parciales,
    total_reposiciones_parciales: round2(
      parciales.reduce((s, e) => s + e.monto, 0),
    ),
  };
}
