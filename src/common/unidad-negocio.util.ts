/**
 * UNIDAD DE NEGOCIO DE UN GASTO (10-dic-2026, API 0.0.159, invariante 153).
 *
 * Pedido del cliente: «lo de la tienda debemos aislarlo como si fuera un
 * módulo de otra empresa completamente aparte, pero que sí le pueda vender
 * de forma sencilla las refacciones a un avión … que esa tienda tenga sus
 * propios gastos, balance, conciliación, ingresos».
 *
 * Cada gasto DICE de quién es el dinero (`gasto.unidad_negocio`, migración
 * 20261210000001):
 *
 *  - `VUELATOUR` (default): dinero de VuelaTour y de sus aviones. Incluye el
 *    CARGO DE BODEGA al avión (medio BODEGA): para el avión es su costo y,
 *    visto desde la tienda, es su VENTA. Ese gasto NO cambia de unidad.
 *  - `TIENDA`: dinero que salió POR la tienda («Air Shop»): los pagos de sus
 *    compras (todo gasto con `compra_id`, lo fuerza el trigger de la BD) y
 *    sus gastos propios. Nunca lleva avión, vuelo ni movimiento de bodega
 *    (CHECK `gasto_tienda_sin_avion_chk`).
 *
 * REGLA PARA TODO LIBRO DE VUELATOUR (Balance general, Libro Dinero, tablero
 * de gastos, pre-cierre, alertas, «otros gastos»): su consulta de `gasto`
 * lleva `.neq(COLUMNA_UNIDAD_NEGOCIO, UNIDAD_TIENDA)`. Un lector nuevo que
 * sume gastos de VuelaTour sin ese filtro vuelve a mezclar los dos negocios.
 *
 * Lo que NO filtra por unidad, a propósito: la conciliación bancaria y la
 * caja chica. Las cuentas de banco y el fondo de efectivo son de VuelaTour:
 * el cargo salió de ahí aunque lo que se compró sea de la tienda.
 */
export const COLUMNA_UNIDAD_NEGOCIO = 'unidad_negocio';
export const UNIDAD_VUELATOUR = 'VUELATOUR';
export const UNIDAD_TIENDA = 'TIENDA';

export type UnidadNegocio = typeof UNIDAD_VUELATOUR | typeof UNIDAD_TIENDA;

export const UNIDADES_NEGOCIO: readonly UnidadNegocio[] = [
  UNIDAD_VUELATOUR,
  UNIDAD_TIENDA,
];

/** Nombre visible de la tienda. Una sola constante: no escribirlo a mano. */
export const NOMBRE_TIENDA = 'Air Shop';

/**
 * LA TIENDA LLEVA SU PROPIO BALANCE (10-dic-2026, invariante 153). Con el
 * interruptor encendido, el Balance general de VuelaTour:
 *  - NO suma «(+) utilidad tienda (inventario)» al resultado de «VUELATOUR
 *    (empresa)» (viaja `empresa.tienda_aparte = true` y pyservices no pinta
 *    la línea);
 *  - NO trae la hoja «inventario» (existencias, costo y utilidad de la
 *    tienda): vive en el balance de la tienda (`GET inventory/tienda/balance`);
 *  - pinta la hoja «refacciones» con lo que cada avión PAGÓ, sin el costo ni
 *    la ganancia de la tienda.
 * Es `boolean` (no literal) a propósito: el camino anterior se conserva
 * compilable y probado por si el cliente pide verlo junto otra vez.
 */
export const TIENDA_LLEVA_SU_BALANCE: boolean = true;

/**
 * Categorías con las que la oficina puede capturar un gasto PROPIO de la
 * tienda (sin compra). Deja fuera, a propósito, todo lo que otro libro
 * reparte por su cuenta sin mirar el avión: FIJO (se prorratea entre la
 * flota), NOMINA (su módulo), GAS/TUAS/PERMISO y las comisiones (son del
 * vuelo) y PERSONAL_DUENO.
 */
export const CATEGORIAS_GASTO_TIENDA: readonly string[] = [
  'REFACCION',
  'PAQUETERIA',
  'SERVICIOS',
  'OPERACIONES',
  'OTRO',
];

export function esUnidadNegocio(v: unknown): v is UnidadNegocio {
  return v === UNIDAD_VUELATOUR || v === UNIDAD_TIENDA;
}

/** ¿El gasto es de la tienda? Sin la columna (fila vieja en memoria) ⇒ no. */
export function esGastoDeTienda(g: {
  unidad_negocio?: string | null;
}): boolean {
  return g.unidad_negocio === UNIDAD_TIENDA;
}

export function categoriaPermitidaEnTienda(categoria: unknown): boolean {
  return (
    typeof categoria === 'string' && CATEGORIAS_GASTO_TIENDA.includes(categoria)
  );
}

/**
 * Qué impide que un gasto sea de la tienda. `null` = se puede. La BD repite
 * el candado del avión/vuelo/bodega con `gasto_tienda_sin_avion_chk`.
 */
export function motivoNoEsDeTienda(g: {
  categoria?: string | null;
  aeronave_id?: string | null;
  vuelo_id?: string | null;
  escala_id?: string | null;
  inventario_movimiento_id?: string | null;
  medio_pago?: string | null;
}): { code: string; message: string } | null {
  if (g.inventario_movimiento_id != null || g.medio_pago === 'BODEGA') {
    return {
      code: 'GASTO_ES_CARGO_DE_BODEGA',
      message: `Este gasto es el cargo de una salida de bodega a un avión: es la venta de ${NOMBRE_TIENDA} y el costo del avión. No se mueve.`,
    };
  }
  if (g.aeronave_id != null || g.vuelo_id != null || g.escala_id != null) {
    return {
      code: 'GASTO_CON_AVION',
      message: `Este gasto está cargado a un avión o a un vuelo: es de VuelaTour. Si en realidad es de ${NOMBRE_TIENDA}, primero quítale el avión y el vuelo.`,
    };
  }
  if (!categoriaPermitidaEnTienda(g.categoria)) {
    return {
      code: 'CATEGORIA_NO_ES_DE_TIENDA',
      message: `Esa categoría no se usa en ${NOMBRE_TIENDA}. Usa Refacción, Paquetería, Servicios, Operaciones u Otro.`,
    };
  }
  return null;
}
