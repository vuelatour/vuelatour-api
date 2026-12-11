import type {
  BalanceCierrePayload,
  BalanceCierreResumenFilaPayload,
} from '../aircraft/cierre-balance.util';
import {
  BadGatewayException,
  Inject,
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
  forwardRef,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { LibroVista } from './libro-vista.types';
import type { EnvVars } from '../../config/env.schema';
import type { UsoIaPayload } from '../ia-uso/ia-uso.service';
import { ConfiguracionService } from '../configuracion/configuracion.service';

export interface RepartoSocioPayload {
  socio_nombre: string;
  porcentaje: number;
  monto_usd: number;
  /**
   * ADITIVO (18/19-oct-2026, API 0.0.94, invariante 92): el MISMO reparto
   * por porcentaje sobre `saldo_mxn` (residuo mayor en centavos, lo decide
   * el API). pyservices lo pinta solo con `reparto_en_pesos`.
   */
  monto_mxn?: number;
  /**
   * ADITIVOS (20-oct-2026, invariante 99; `reparto_como_balance`): su parte
   * del saldo ANTES de la reserva (`utilidad_*`), su parte de la reserva de
   * overhaul («cuánto debe guardar», `reserva_*`) y si se le descuenta
   * (`descuenta_reserva` ⇒ `monto_* = utilidad_* − reserva_*`).
   */
  utilidad_usd?: number;
  utilidad_mxn?: number;
  reserva_usd?: number;
  reserva_mxn?: number;
  descuenta_reserva?: boolean;
}

/**
 * Composición COTIZADA (pre-IVA + su IVA) del ingreso de VuelaTour — nombres
 * exactos de `RepartoOtrosIngresosDesglose` (pyservices app/schemas/reparto.py).
 * Solo informativo: nada de esto se reparte.
 */
export interface RepartoOtrosIngresosDesglosePayload {
  tuas_usd: number;
  extras_usd: number;
  pernocta_usd: number;
  /** Comisión del vendedor (pre-IVA): ingreso de VuelaTour, no del avión. */
  comision_usd: number;
  iva_usd: number;
}

/**
 * Un vuelo del avión en el PDF/XLSX del reparto — nombres exactos de
 * `RepartoVueloLinea` (pyservices). `cobrado_usd`/`pendiente_usd` son la
 * PARTE DEL AVIÓN (venta del avión); `participacion` < 1 = multi-avión.
 */
export interface RepartoVueloLineaPayload {
  folio: number | string | null;
  cliente: string | null;
  /**
   * CLAVES SIN APODO EN LOS DOCUMENTOS (23-oct-2026, API 0.0.105, invariante
   * 106; ADITIVOS): el CONSECUTIVO del vuelo dentro de su cliente
   * (`vuelo.consecutivo_cliente`; null sin la migración 20261013000006) y la
   * RUTA del vuelo (la misma del detalle del reparto: «CUN → MID», con la
   * etiqueta multi-avión si aplica). Viajan SIEMPRE desde el 0.0.105; un
   * pyservices anterior los ignora.
   */
  consecutivo_cliente?: number | null;
  fecha: string | null;
  ruta?: string | null;
  estado: string | null;
  cobrado_usd: number;
  pendiente_usd: number;
  /**
   * ADITIVOS (0.0.94, invariante 92): la parte del avión cobrada / pendiente
   * EN PESOS (round2(USD × K del vuelo)); null = sin ningún T.C. ⇒ «—».
   */
  cobrado_mxn?: number | null;
  pendiente_mxn?: number | null;
  participacion: number;
  multi_avion: boolean;
  /** Tramos de este avión ("CUN→MID"); informativo. */
  tramos_avion: string | null;
}

/**
 * CIERRE POR AVIÓN (23-oct-2026, API 0.0.104, invariante 105; ADITIVO):
 * `aviones[].cierre_avion` del payload del PDF/XLSX del reparto — el mismo
 * shape que `GET /v1/profit-sharing` (`RepartoCierreAvion` de pyservices).
 * Solo viaja con la migración por avión; pyservices lo pinta si llega.
 */
export interface RepartoCierreAvionPayload {
  estado: 'ABIERTO' | 'CERRADO' | 'REABIERTO';
  cerrado_at: string | null;
  cerrado_por_nombre: string | null;
  reabierto_at: string | null;
  reabierto_por_nombre: string | null;
  version: number | null;
  coincide_con_snapshot: boolean | null;
}

/**
 * Bloque `cierre` del payload del reparto (invariante 89; `RepartoCierre`
 * de pyservices). Desde la invariante 105 `estado` puede ser `PARCIAL` y
 * viajan `aviones_activos` («M») y `aviones_cerrados` (matrículas).
 */
export interface RepartoCierrePayload {
  disponible: true;
  periodo: string | null;
  estado: 'ABIERTO' | 'PARCIAL' | 'CERRADO' | 'REABIERTO';
  cerrado_at: string | null;
  cerrado_por_nombre: string | null;
  reabierto_at: string | null;
  reabierto_por_nombre: string | null;
  version: number | null;
  coincide_con_snapshot: boolean | null;
  diferidos_salen: unknown[];
  diferidos_entran: unknown[];
  pendientes_que_pasarian: unknown[];
  aviones_activos?: number;
  aviones_cerrados?: string[];
}

export interface RepartoAvionPayload {
  matricula: string;
  modelo: string;
  ingresos_cobrado_usd: number;
  pendiente_cobro_usd: number;
  /**
   * Deuda COMPLETA del cliente pendiente de cobro (total de la cotización −
   * cobrado, USD), SIN partir entre avión y VuelaTour. Informativo: lo que
   * el cliente aún debe; `pendiente_cobro_usd` es solo la parte del AVIÓN.
   */
  pendiente_bruto_usd?: number;
  gastos_directos_usd: number;
  /**
   * ADITIVOS (23-oct-2026, API 0.0.103, invariante 104): el COMBUSTIBLE (GAS)
   * ya NO está dentro de `gastos_directos_*`: viaja aparte, su propia línea
   * de la cascada (como «COMBUSTIBLE DEL MES» en el Excel del cliente), y la
   * «utilidad antes de gastos» (cobrado − comisiones − directos − AFAC) es
   * la línea del Excel. Un pyservices anterior los ignora.
   */
  combustible_usd?: number;
  utilidad_antes_gastos_usd?: number;
  gastos_indirectos_usd: number;
  permisos_usd: number;
  otros_usd: number;
  reserva_overhaul_usd: number;
  saldo_usd: number;
  reparto: RepartoSocioPayload[];
  /**
   * Ingreso de VUELATOUR excluido del reparto del avión (regla 28-ago):
   * TUAS + extras + pernocta cobrados + su IVA (particionIngresoVuelo).
   * Informativo: no entra a saldo_usd ni al reparto de socios.
   */
  otros_ingresos_vuelatour_usd?: number;
  /** Composición cotizada del bloque anterior (incluye comision_usd). */
  otros_ingresos_vuelatour_desglose?: RepartoOtrosIngresosDesglosePayload;
  /** Detalle de vuelos del avión (vacío = el PDF no lo imprime). */
  vuelos?: RepartoVueloLineaPayload[];
  /**
   * ADITIVOS (29-ago-2026): gastos MXN sin tc_gasto convertidos con el TC
   * oficial de referencia del día del gasto, y vuelos cuyos cobros MXN sin
   * TC se convirtieron con el TC oficial del día de la cotización. Ya están
   * DENTRO de los montos; solo alimentan una nota del PDF/XLSX.
   */
  gastos_tc_oficial?: { count: number; monto_mxn: number };
  cobros_tc_oficial_count?: number;
  /**
   * ADITIVOS (13-oct-2026, API 0.0.75, invariante 67): ingresos registrados
   * en Ingresos y ASIGNADOS a este avión, netos de comisión bancaria.
   * `otros_ingresos_avion_usd` SUMA al saldo (`saldo_usd` YA lo incluye: el
   * renderer jamás lo vuelve a sumar); `otros_ingresos_avion_sin_tc_mxn` =
   * los MXN sin T.C. propio ni oficial (NO entraron al saldo); la lista es
   * el detalle por ingreso. El API los manda SIEMPRE (0 / []). OJO: NO son
   * `otros_ingresos_vuelatour_usd` (TUAs/extras de VuelaTour, informativo).
   */
  otros_ingresos_avion_usd?: number;
  otros_ingresos_avion_sin_tc_mxn?: number;
  otros_ingresos_avion?: RepartoOtroIngresoLineaPayload[];
  /**
   * REPARTO EN PESOS (18/19-oct-2026, API 0.0.94, invariante 92; §2b del
   * contrato, nombres EXACTOS de `RepartoAvion` de pyservices 16d6e2f). La
   * MISMA cascada en PESOS REALES: venta del avión × el K de su vuelo (T.C.
   * de la cotización ?? oficial del día de la cotización), comisiones con la
   * fuente única del balance, gastos MXN tal cual (también los que no tienen
   * T.C.: no llegan a dólares pero sus pesos son reales), USD × su T.C. o el
   * oficial de su día, reserva × el oficial del cierre, otros ingresos con
   * su neto en pesos. Los cobros MXN sin ningún T.C. (`cobros_sin_tc_mxn`)
   * quedan FUERA de los pesos como de los dólares. `saldo_mxn` = el
   * `saldo_disponible_mxn` de la pantalla; `otros_mxn` = los otros
   * prorrateados. `pesos_sin_tc_usd` > 0 ⇒ el saldo en pesos está
   * incompleto (pyservices lo avisa). `reserva_tc` = el oficial del cierre
   * con que se pasó la reserva (null sin dato). Viajan SIEMPRE desde el
   * 0.0.94; pyservices los pinta solo con `reparto_en_pesos`.
   */
  ingresos_cobrado_mxn?: number;
  comisiones_venta_mxn?: number;
  pendiente_cobro_mxn?: number;
  gastos_directos_mxn?: number;
  combustible_mxn?: number;
  utilidad_antes_gastos_mxn?: number;
  gastos_indirectos_mxn?: number;
  permisos_mxn?: number;
  otros_mxn?: number;
  reserva_overhaul_mxn?: number;
  otros_ingresos_avion_mxn?: number;
  saldo_mxn?: number;
  pesos_sin_tc_usd?: number;
  reserva_tc?: number | null;
  /**
   * ADITIVOS (20-oct-2026, invariante 99; `reparto_como_balance`): la
   * PROVISIÓN AFAC que resta del saldo (tarifa × horas cobradas, la columna
   * T del balance) y la reserva de overhaul que VuelaTour RETIENE a los
   * socios que la descuentan. Con la bandera, `reserva_overhaul_*` es solo
   * informativa (ya no resta del saldo).
   */
  afac_reservado_usd?: number;
  afac_reservado_mxn?: number;
  afac_horas_cobradas_hr?: number;
  afac_tarifa_usd_hr?: number | null;
  reserva_retenida_usd?: number;
  reserva_retenida_mxn?: number;
  /** LA RESERVA RESTA EN LA CASCADA, ANTES DEL TOTAL (9-nov-2026, API
   *  0.0.129, invariante 125; ADITIVA): `saldo_*` ya descontó
   *  `reserva_overhaul_*`; pyservices pinta la reserva como una resta más,
   *  después de los fijos prorrateados y antes del saldo. Sin ella (API
   *  previo) el saldo era ANTES de la reserva y la reserva solo se
   *  informaba. */
  reserva_overhaul_en_cascada?: boolean;
}

/**
 * Un ingreso ASIGNADO a un avión en el PDF/XLSX del reparto (13-oct-2026,
 * API 0.0.75, invariante 67) — nombres exactos de `RepartoOtroIngresoLinea`
 * (pyservices app/schemas/reparto.py). `categoria` = etiqueta amable;
 * `concepto` = descripción · cliente|pagador; `monto` = BRUTO en su moneda;
 * `usd` = lo que SUMÓ al saldo (null = MXN sin T.C.: no entró).
 */
export interface RepartoOtroIngresoLineaPayload {
  clave: string;
  fecha: string;
  categoria: string;
  concepto: string;
  monto: number;
  moneda: 'MXN' | 'USD';
  comision: number | null;
  usd: number | null;
  /**
   * ADITIVO (0.0.94, invariante 92): el neto EN PESOS (MXN tal cual; USD ×
   * su T.C. propio); null = USD sin T.C. (no llegó a pesos).
   */
  mxn?: number | null;
}

/** Resumen global del TC oficial de respaldo usado en el periodo (nota). */
export interface RepartoTcOficialPayload {
  vuelos: number;
  gastos: { count: number; monto_mxn: number };
  /** Fuentes legibles ("open.er-api", "BCE (frankfurter)"). */
  fuentes: string[];
  leyenda: string;
  /**
   * ADITIVO (13-oct-2026, API 0.0.75, invariante 67): otros ingresos de los
   * aviones en MXN convertidos con el T.C. oficial de su día (Σ neto MXN).
   * Informativo para el panel; pyservices hoy lo ignora (`extra` ignorado).
   */
  ingresos?: { count: number; monto_mxn: number };
}

export interface RepartoPdfPayload {
  periodo_desde: string;
  periodo_hasta: string;
  generado: string;
  aviones: RepartoAvionPayload[];
  /** Σ otros_ingresos_vuelatour_usd de todos los aviones (informativo). */
  otros_ingresos_vuelatour_total_usd?: number;
  /** Composición del Σ anterior (Σ de los desgloses por avión). */
  otros_ingresos_vuelatour_desglose?: RepartoOtrosIngresosDesglosePayload;
  /** Nota global del TC oficial de respaldo (29-ago); opcional. */
  tc_oficial?: RepartoTcOficialPayload;
  /**
   * ADITIVA (13-oct-2026, API 0.0.74, invariante 61): «0.0.74: comisión del
   * vendedor solo como gasto real, en dos categorías» —
   * `comisiones_venta_usd` = parte del avión de la comisión bancaria (en la
   * vigencia) + los pagos «Comisión del vendedor (avión)» (× su parte, en
   * cualquier fecha); la «(VuelaTour)» la paga VuelaTour; sin provisión.
   * Viaja SIEMPRE desde el 0.0.74; pyservices cambia con ella solo textos.
   * Un API previo no la manda.
   */
  comision_vendedor_solo_gasto_real?: true;
  /**
   * ADITIVA (18/19-oct-2026, API 0.0.94, invariante 92): el PDF y el Excel
   * del reparto van EN PESOS (los `*_mxn` de cada avión, `monto_mxn` de
   * cada socio, `cobrado_mxn`/`pendiente_mxn` de cada vuelo y `mxn` de cada
   * otro ingreso); los dólares quedan informativos. Viaja SIEMPRE desde el
   * 0.0.94; pyservices (16d6e2f) solo enciende con un `true` JSON y sin ella
   * pinta byte a byte lo de siempre. pyservices acepta además
   * `gastos_por_categoria[i].mxn`, pero el API NO manda `gastos_por_categoria`
   * al PDF/XLSX (nunca lo mandó: la tabla no se imprime).
   */
  reparto_en_pesos?: true;
  /**
   * ADITIVA (20-oct-2026, invariante 99): LA CASCADA DEL BALANCE — la
   * provisión AFAC resta (`afac_reservado_*`), la reserva de overhaul solo
   * se informa (por socio: `reparto[].reserva_*`) y se descuenta solo a quien
   * lleva `descuenta_reserva` (`reserva_retenida_*`). pyservices pinta la
   * cascada nueva solo con un `true` JSON; sin ella, la de siempre.
   */
  reparto_como_balance?: true;
  /**
   * CIERRE DE MES (invariante 89; ADITIVO, solo con la migración): estado
   * del mes y las listas de diferidos. Desde la invariante 105 `estado`
   * puede ser `PARCIAL` + `aviones_activos` / `aviones_cerrados`.
   */
  cierre?: RepartoCierrePayload;
}

export type TablaColumnaTipo = 'texto' | 'money' | 'numero' | 'entero' | 'pct';
export interface TablaColumnaPayload {
  label: string;
  tipo?: TablaColumnaTipo;
}
export interface TablaXlsxPayload {
  titulo: string;
  subtitulo?: string;
  columnas: TablaColumnaPayload[];
  filas: (string | number | null)[][];
  totales?: (string | number | null)[];
  /** Bloque resumen arriba de la tabla: pares [etiqueta, valor]. */
  resumen_titulo?: string;
  resumen?: (string | number | null)[][];
  /**
   * ADITIVO: celdas de `filas` a resaltar (índices 0-based relativos a
   * `filas`; color hex sin "#", default naranja ED7D31). P. ej. los montos
   * SIN conciliar del reporte de conciliación. Omitirlo = render de siempre.
   */
  resaltes?: { fila: number; col: number; color?: string }[];
  /**
   * ADITIVO (9-sep-2026): varias HOJAS en el mismo libro (auditoría Paywise:
   * Cotejo / Paywise sin cobro / Cobros sin Paywise). Cada hoja trae su
   * propio título (nombre de la pestaña), columnas, filas, totales y
   * resaltes. Con `hojas`, los campos de nivel raíz solo nombran el libro.
   */
  hojas?: TablaHojaPayload[];
}

/**
 * Excel de la REPOSICIÓN de caja chica (24-sep-2026):
 * `POST /reportes/caja-chica-reposicion.xlsx` (pyservices
 * `CajaChicaReposicionRequest`). Todo llega calculado — pyservices solo pinta.
 */
export interface CajaChicaDatoPayload {
  etiqueta: string;
  /** number = monto ("$"#,##0.00); string = texto tal cual. */
  valor: number | string | null;
  nota?: string | null;
  destacado?: boolean;
}

export interface CajaChicaFilaPayload {
  /** Fecha de pared YYYY-MM-DD (en Excel: fecha real dd/mm/aaaa). */
  fecha: string;
  tipo: string;
  categoria: string;
  descripcion: string;
  vuelo: string;
  matricula: string;
  gasto: number | null;
  otro: number | null;
  comprobante: string;
  facturacion: string;
  capturo: string;
  capturado: string;
  saldo: number;
  por_reponer: number;
  resaltar: boolean;
}

export interface CajaChicaReposicionPayload {
  titulo: string;
  subtitulo: string;
  hoja: string;
  encabezado_titulo: string;
  encabezado: CajaChicaDatoPayload[];
  filas: CajaChicaFilaPayload[];
  n_gastos: number;
  total_gastos: number;
  total_otros: number | null;
  totales_titulo: string;
  totales: CajaChicaDatoPayload[];
  avisos: string[];
  sin_filas: string;
}

/**
 * La tabla pedida como LIBRO EN PANTALLA (`POST /pdf/tabla-libro`,
 * 11-dic-2026): el payload del .xlsx TAL CUAL más dos metadatos que
 * pyservices copia a la raíz del libro.
 */
export interface TablaLibroPayload extends TablaXlsxPayload {
  /** Nombre con el que se descargaría el .xlsx. */
  archivo?: string | null;
  /** Cuándo se armó (ISO). */
  generado?: string | null;
}

export interface TablaHojaPayload {
  titulo: string;
  subtitulo?: string;
  columnas: TablaColumnaPayload[];
  filas: (string | number | null)[][];
  totales?: (string | number | null)[];
  resumen_titulo?: string;
  resumen?: (string | number | null)[][];
  resaltes?: { fila: number; col: number; color?: string }[];
}

export interface ReporteVueloLineaPayload {
  fecha?: string | null;
  concepto?: string;
  detalle?: string | null;
  moneda?: string | null;
  monto?: number | null;
  /** Litros cargados (solo líneas de combustible; precio x litro = monto/litros). */
  litros?: number | null;
}
export interface ReporteVueloTramoPayload {
  orden: number;
  ruta: string;
  pasajeros?: number | null;
  pasajeros_nombres?: string | null;
  taco_salida?: number | null;
  taco_llegada?: number | null;
  horas?: number | null;
  es_ferry?: boolean;
  // Tripulación por tramo (29-ago, aditivo; pyservices ignora lo que no
  // conoce): piloto/copiloto EFECTIVOS y apoyos efectivos (nombres).
  piloto?: string | null;
  copiloto?: string | null;
  apoyos?: string[];
  // Tacómetro OMITIDO por la oficina (15-oct-2026, invariante 79, ADITIVOS
  // al final; pyservices ignora llaves extra y `horas` sigue null).
  taco_omitido?: boolean;
  taco_omitido_motivo?: string | null;
  taco_omitido_por_nombre?: string | null;
  taco_omitido_at?: string | null;
}
// ===== Bitácoras de vuelo del avión (PDF): una TIRA (página) por libro —
// planeador, motor, hélice — con las mismas filas y distinto tiempo
// acumulado. Espejo de BitacoraTacoRequest/BitacoraTira en pyservices. =====
export type BitacoraTiraTipo = 'PLANEADOR' | 'MOTOR' | 'HELICE';
/** Fila de una tira: UN vuelo. tiempo_* = acumulado del componente derivado
 *  del tacómetro (null ⇒ el PDF pinta "—" para llenarlo a mano). */
export interface BitacoraTiraFilaPayload {
  fecha: string;
  taco_inicial: number;
  horas: number;
  taco_final: number;
  tiempo_inicial: number | null;
  tiempo_final: number | null;
  ruta: string;
}
export interface BitacoraTiraPayload {
  tipo: BitacoraTiraTipo;
  /** "Bitácora de planeador", "Bitácora de motor izquierdo", ... */
  titulo: string;
  /** Encabezado de las columnas de tiempo: "Tiempo planeador", ... */
  etiqueta: string;
  /** Origen de la base (gris chico bajo el encabezado) o null. */
  nota: string | null;
  /** false ⇒ solo las columnas de tacómetro (sin columnas de tiempo). */
  con_tiempo: boolean;
  filas: BitacoraTiraFilaPayload[];
}
export interface BitacoraTacoPayload {
  matricula: string;
  modelo: string | null;
  desde: string | null;
  hasta: string | null;
  generado: string;
  tiras: BitacoraTiraPayload[];
}
// ===== Recibo de pago por cobro (PDF NO fiscal). Espejo de
// ReciboPdfRequest en pyservices (todo con default allá: skew tolerante). =====
export interface ReciboAbonoPdfPayload {
  fecha?: string | null;
  /** Negativo = reembolso (se pinta restando, con su etiqueta). */
  monto?: number;
  moneda?: string;
  /** "Abono" / "Reembolso". */
  etiqueta?: string | null;
}
export interface ReciboPdfPayload {
  folio_recibo?: string;
  empresa?: string;
  cliente?: string;
  vuelo_folio?: string;
  ruta?: string;
  fecha_vuelo?: string | null;
  fecha_cobro?: string | null;
  /** BRUTO que pagó el cliente, en su moneda (sin comisión bancaria). */
  monto?: number;
  moneda?: string;
  tc_usd_mxn?: number | null;
  equivalente_usd?: number | null;
  /** Método YA legible ("Transferencia", "BillPocket"…). */
  metodo?: string;
  cuenta_destino?: string | null;
  referencia?: string | null;
  total_cotizacion_usd?: number;
  cobrado_a_la_fecha_usd?: number;
  saldo_pendiente_usd?: number;
  liquidado?: boolean;
  sin_tc_nota?: string | null;
  notas?: string | null;
  cobros_previos?: ReciboAbonoPdfPayload[];
  // ===== Recibo del SOBRE de grupo (4-sep-2026), campos ADITIVOS: el
  // schema de pyservices los ignora hasta que la plantilla los pinte. =====
  /** "G-12" cuando el recibo es de un sobre de grupo. */
  grupo_folio?: string | null;
  /** Aeronaves vivas del grupo. */
  aviones_n?: number | null;
  /** Pasajeros totales del grupo. */
  pasajeros_total?: number | null;
}
// ===== Libro "Dinero <periodo>" (réplica del control manual del equipo) =====
export interface DineroCobroPagoPayload {
  fecha?: string | null;
  monto_mxn?: number | null;
}
export interface DineroVueloFilaPayload {
  /**
   * Columna CLAVE: «#364» (+ « (50 % N4142R)» en multi-avión). Desde el
   * 23-oct-2026 (API 0.0.105, invariante 106) SOLO el folio: ya no el ID por
   * cliente («beh05-011026») ni el legado («vtbeh» / «vtservicio»); el
   * cliente, la ruta y el consecutivo van en sus columnas.
   */
  clave: string;
  /**
   * CLAVES SIN APODO (invariante 106; ADITIVOS, viajan SIEMPRE desde el
   * 0.0.105): nombre COMPLETO del cliente tal cual (`CLIENTE_VUELO_SERVICIO`
   * = «Vuelo de servicio» en un tramo de taller sin pasajeros) y el
   * CONSECUTIVO del vuelo dentro de su cliente (`vuelo.consecutivo_cliente`;
   * null sin la migración 20261013000006). `servicio: true` SOLO en el
   * vuelo de servicio (antes su clave era «vtservicio»).
   */
  cliente?: string | null;
  consecutivo_cliente?: number | null;
  servicio?: true;
  matricula?: string | null;
  color?: string | null;
  fecha?: string | null;
  ruta: string;
  tiempo?: number | null;
  venta_hr_usd?: number | null;
  venta_hr_mxn?: number | null;
  iva_hr_usd?: number | null;
  venta_hr_masiva_usd?: number | null;
  total_cobrado_usd?: number | null;
  iva_total_usd?: number | null;
  tc_venta?: number | null;
  total_cobrado_mxn?: number | null;
  iva_total_mxn?: number | null;
  total_siva_mxn?: number | null;
  status_cobro?: string | null;
  cobros?: DineroCobroPagoPayload[];
  total_cobros_mxn?: number | null;
  me_deben_mxn?: number | null;
  /**
   * Columna «FACTURA VUELATOUR» (fuente única `etiquetasFacturaDeVuelos`):
   * folio/estatus registrado o, desde el 13-oct-2026 (invariante 60),
   * «Pendiente de factura» / «No lleva factura» según los cobros del vuelo;
   * `null` = sin cobros. pyservices lo pinta tal cual.
   */
  factura_vuelatour?: string | null;
  /**
   * Total que paga el CLIENTE (monto_total_usd y su MXN): informativo al
   * lado de la venta del avión — regla 28-ago (la venta excluye TUAS/
   * extras/pernocta; el cruce venta + ingreso VuelaTour == total cliente).
   */
  total_cliente_usd?: number | null;
  total_cliente_mxn?: number | null;
  /**
   * Regla B (28-ago-2026, vuelo multi-avión): fracción de la venta del
   * avión que lleva ESTA fila (1 en vuelos de un solo avión) y si el vuelo
   * emitió una fila por avión (la clave lleva el sufijo "(50 % N4142R)").
   */
  participacion?: number | null;
  multi_avion?: boolean;
  /** CIERRE DE MES (invariante 89; ADITIVOS, solo con la migración). */
  cierre_marca?: string | null;
  diferido_de?: string | null;
  diferido_a?: string | null;
}
export interface DineroOtroIngresoFilaPayload {
  /** «#364» en las filas de un vuelo (invariante 106); «ING-n» en las sueltas. */
  clave: string;
  /**
   * CLAVES SIN APODO (23-oct-2026, API 0.0.105, invariante 106; ADITIVOS):
   * SOLO en las filas de un VUELO: nombre completo del cliente, consecutivo
   * del vuelo dentro de su cliente (null sin la migración) y la ruta de la
   * hoja de vuelos («cun-mid»). Las filas ING-n no los llevan.
   */
  cliente?: string | null;
  consecutivo_cliente?: number | null;
  fecha_vuelo?: string | null;
  ruta?: string | null;
  concepto_egreso?: string | null;
  egreso_mxn?: number | null;
  fecha_egreso?: string | null;
  /** Nota/comentario de la celda del egreso (p. ej. "PROVISIÓN…"). */
  nota_egreso?: string | null;
  concepto_ingreso?: string | null;
  ingreso_mxn?: number | null;
  fecha_ingreso?: string | null;
  remanente_mxn?: number | null;
  /** Misma etiqueta que `factura_vuelatour` de la hoja 1 (invariante 60: «Pendiente de factura» / «No lleva factura» / null = sin cobros). */
  factura?: string | null;
  /**
   * ADITIVOS (13-oct-2026, API 0.0.75, invariante 67): SOLO en las filas de
   * `DineroXlsxPayload.otros_ingresos_avion` (ingresos ING-n asignados a un
   * avión): su matrícula y su color (la CLAVE se tiñe). Las demás filas no
   * los llevan.
   */
  matricula?: string | null;
  avion_color?: string | null;
}
export interface DineroOtroGastoFilaPayload {
  fecha?: string | null;
  concepto: string;
  monto_mxn?: number | null;
  acumulado_mxn?: number | null;
}
export interface DineroUtilidadAvionPayload {
  matricula: string;
  gastos_indirectos_mxn?: number | null;
  otros_gastos_mxn?: number | null;
  permisos_mxn?: number | null;
  /** "Gasto de combustible" del mes del avión (pestaña Combustible). */
  combustible_mxn?: number | null;
  /**
   * ADITIVO (13-oct-2026, API 0.0.75, invariante 67): Σ NETO MXN
   * (remanente: ingreso − comisión bancaria) de los ingresos ING-n
   * asignados a este avión. La llave viaja SOLO con dato; un avión que solo
   * tiene ingresos entra con las otras 4 llaves en null.
   */
  otros_ingresos_mxn?: number | null;
}

/** Fila de la pestaña "Combustible" del Libro Dinero (26-ago-2026). */
export interface DineroCombustibleFilaPayload {
  fecha?: string | null;
  /** Matrícula del avión ('—' = carga sin avión, pendiente de asignar). */
  matricula: string;
  avion_color?: string | null;
  concepto: string;
  litros?: number | null;
  monto_mxn?: number | null;
  acumulado_mxn?: number | null;
}
export interface DineroXlsxPayload {
  periodo_desde?: string | null;
  periodo_hasta?: string | null;
  generado?: string | null;
  leyenda_colores?: {
    matricula: string;
    modelo?: string;
    color?: string | null;
  }[];
  vuelos: DineroVueloFilaPayload[];
  otros_ingresos: DineroOtroIngresoFilaPayload[];
  /**
   * ADITIVA (13-oct-2026, API 0.0.75, invariante 67): los ingresos ING-n
   * ASIGNADOS a un avión (misma fila de `filaLibroDeIngreso` + `matricula`
   * y `avion_color`), en el orden del lector. NO están en `otros_ingresos`
   * ni en `utilidades_otros_ingresos_mxn` (ni su ingreso ni su comisión):
   * cuentan en el balance y el reparto de su avión y, en 'utilidades', en
   * `utilidades_aviones[].otros_ingresos_mxn`. Viaja SOLO con filas: sin
   * ingresos con avión el payload es byte-idéntico.
   */
  otros_ingresos_avion?: DineroOtroIngresoFilaPayload[];
  otros_gastos: DineroOtroGastoFilaPayload[];
  /** Pestaña "Combustible": el gas del mes por avión (26-ago-2026). */
  combustible?: DineroCombustibleFilaPayload[];
  combustible_total_mxn?: number | null;
  combustible_litros?: number | null;
  combustible_precio_litro?: number | null;
  /** Cargas del mes sin avión (van marcadas en la pestaña). */
  combustible_sin_avion?: number;
  /** "Gasto de combustible" del mes: resta en la hoja utilidades. */
  utilidades_combustible_mxn?: number | null;
  /**
   * Otros ingresos del mes NETOS del pago al vendedor (Σ ingreso_mxn de la
   * hoja "otros ingresos" − Σ pagado de verdad con gastos de las DOS
   * categorías del pago al vendedor − comisiones de ingresos; hasta el
   * 0.0.73 también − Σ provisiones de comisión): esos egresos no son gasto
   * de ninguna otra hoja, así que si no se descuentan aquí la utilidad los
   * cuenta como ingreso puro.
   */
  utilidades_otros_ingresos_mxn?: number | null;
  /**
   * Provisión VIVA del pago al vendedor (vuelos sin gasto real) ya descontada
   * arriba (informativo). SIEMPRE 0 desde el API 0.0.74 (invariante 61: ya
   * no hay provisión en ningún libro); la llave se conserva por compat de
   * forma — retirar en un lote futuro.
   */
  utilidades_comision_vendedor_provisionada_mxn?: number | null;
  /**
   * ADITIVO (28-sep-2026, invariante 31): pagado DE VERDAD al vendedor ya
   * descontado arriba — desde el 0.0.74 (invariante 61) la Σ de las DOS
   * categorías («Comisión del vendedor (VuelaTour)» y «(avión)»). Viaja
   * SOLO si algún vuelo del periodo tuvo pago real: pyservices cambia sus
   * leyendas solo con él (sin él, Excel byte-idéntico).
   */
  utilidades_comision_vendedor_pagada_mxn?: number | null;
  /**
   * ADITIVO (13-oct-2026, API 0.0.74, invariante 61), SOLO informativo: de
   * lo pagado, la Σ MXN de los pagos «Comisión del vendedor (avión)» de
   * vuelos que carga un avión (ya dentro de la llave de arriba: este libro
   * es la caja de VuelaTour). Es la diferencia ESPERADA con el bloque
   * VUELATOUR del Balance general. Viaja SOLO si es > 0.
   */
  utilidades_comision_vendedor_avion_mxn?: number | null;
  utilidades_otros_gastos_mxn?: number | null;
  utilidades_tc?: number | null;
  utilidades_aviones?: DineroUtilidadAvionPayload[];
  /**
   * ADITIVA (13-oct-2026, API 0.0.74, invariante 61): «0.0.74: comisión del
   * vendedor solo como gasto real, en dos categorías» — sin pago real la
   * fila de comisión de 'Otros ingresos' NO lleva egreso (ya no hay
   * provisión) y `utilidades_otros_ingresos_mxn` solo resta lo pagado de
   * verdad (las dos categorías). Viaja SIEMPRE desde el 0.0.74; pyservices
   * cambia con ella solo las leyendas (fila 2 de 'Otros ingresos', filas 6 y
   * 9 de 'utilidades'). Un API previo no la manda.
   */
  comision_vendedor_solo_gasto_real?: true;
  /** CIERRE DE MES (invariante 89; ADITIVO, solo con la migración). */
  cierre?: BalanceCierrePayload;
}

export interface ReporteVueloPayload {
  generado: string;
  folio: string;
  cliente?: string;
  aeronave?: string | null;
  piloto?: string | null;
  copiloto?: string | null;
  /** Apoyos de nivel vuelo (nombres; 29-ago, aditivo). */
  apoyos?: string[];
  tipo?: string;
  estado?: string;
  ruta?: string;
  fecha_vuelo?: string | null;
  fecha_traslado_final?: string | null;
  pasajeros?: number;
  pasajeros_nombres?: string | null;
  tarifa_tipo?: string | null;
  tarifa_hora_usd?: number | null;
  tiempo_cobrable_hr?: number | null;
  subtotal_usd?: number;
  tuas_usd?: number;
  /** Detalle de TUAS por aeropuerto CON su moneda (líneas del desglose
   *  canónico, informativas; la fila numérica tuas_usd sigue cuadrando). */
  tuas_detalle?: string[];
  iva_usd?: number;
  viaticos_pernocta_usd?: number;
  extras_total_usd?: number;
  ajuste_final_usd?: number;
  total_usd?: number;
  total_mxn?: number | null;
  tc_usd_mxn?: number | null;
  // Comisión del vendedor (interna, pre-IVA).
  comision_vendedor_usd?: number;
  comision_vendedor_nombre?: string | null;
  /**
   * Lo que VuelaTour paga al vendedor y RESTA la ganancia de este reporte.
   * Desde el 13-oct-2026 (decisión 3, invariante 73): el pago REAL = Σ de
   * los gastos del vuelo de las dos categorías del pago al vendedor, en USD
   * (MXN ÷ tc_gasto o el T.C. del vuelo; sin T.C. no se resta y va en
   * notas); 0 explícito si la cotización trae comisión y no hay pago
   * capturado; null sin comisión ni pagos. Antes: el COTIZADO
   * (`pagoVendedorUsd`, comisión + su IVA).
   */
  pago_vendedor_usd?: number | null;
  /** total − pago_vendedor_usd (CANCELADO: lo retenido − ese pago). */
  neto_vuelatour_usd?: number | null;
  /**
   * ADITIVA (13-oct-2026, invariante 73): `pago_vendedor_usd` es SOLO gasto
   * real (misma bandera de los libros, invariante 61). Un pyservices previo
   * la ignora.
   */
  comision_vendedor_solo_gasto_real?: true;
  /**
   * ADITIVO (invariante 73): la comisión COTIZADA con su IVA
   * (`pagoVendedorUsd`) como DATO de la cotización — jamás se resta. null
   * sin comisión.
   */
  pago_vendedor_cotizado_usd?: number | null;
  metodo_cobro?: string | null;
  tramos?: ReporteVueloTramoPayload[];
  // Comparación horas cotizadas vs voladas (utilidad operativa) + motivos.
  horas_cotizadas_hr?: number | null;
  horas_voladas_hr?: number | null;
  horas_delta_hr?: number | null;
  notas_horas?: string[];
  cobros?: ReporteVueloLineaPayload[];
  total_cobrado_usd?: number;
  /** Comisiones bancarias de los cobros (USD): el banco depositó menos. */
  comision_banco_usd?: number;
  /** Total cobrado − comisiones bancarias = lo que entró a la cuenta. */
  total_cobrado_neto_usd?: number | null;
  saldo_usd?: number;
  combustible?: ReporteVueloLineaPayload[];
  gastos?: ReporteVueloLineaPayload[];
  // ===== Economía del vuelo (formato de los Excel de control del equipo:
  // "Balance VGV" / "Dinero"): venta vs costo, remanente y ganancia. =====
  /** Tacómetro global: primera salida y última llegada con lectura. */
  taco_inicio?: number | null;
  taco_fin?: number | null;
  /** Gastos del vuelo convertidos a USD (misma regla que el reparto:
   *  USD directo, MXN ÷ tc_gasto; los sin TC se excluyen y se reportan). */
  gastos_total_usd?: number;
  combustible_total_usd?: number;
  gastos_sin_tc_count?: number;
  gastos_sin_tc_mxn?: number;
  /** Venta sin IVA (total − IVA): base del % de ganancia, como en el Excel. */
  venta_sin_iva_usd?: number;
  /** Venta (total c/IVA) − gastos del vuelo. */
  remanente_usd?: number | null;
  /** Remanente − pago REAL al vendedor (invariante 73) − comisiones bancarias. */
  ganancia_final_usd?: number | null;
  /** Ganancia / horas cobradas (fallback: voladas), como el Excel. */
  ganancia_x_hr_usd?: number | null;
  /** Ganancia / venta sin IVA. */
  ganancia_pct?: number | null;
  notas?: string | null;
  /**
   * Partición del ingreso (regla 28-ago, particionIngresoVuelo): venta del
   * AVIÓN (tiempo + ajuste + IVA proporcional) e ingreso de VUELATOUR (TUAS
   * + extras + pernocta + comisión del vendedor + su IVA). Suman total_usd.
   */
  venta_avion_usd?: number | null;
  otros_ingresos_vuelatour_usd?: number | null;
  /**
   * Regla B (28-ago-2026): vuelo MULTI-AVIÓN — reparto de la venta del
   * avión entre los aviones que volaron sus tramos (participacionPorAeronave
   * + repartirUsd; Σ venta_usd == venta_avion_usd). Solo viaja cuando
   * participa más de un avión.
   */
  participacion_aviones?: ReporteVueloParticipacionPayload[];
}
export interface ReporteVueloParticipacionPayload {
  aeronave_id: string;
  matricula: string;
  /** Fracción (0, 1], 4 decimales. */
  factor: number;
  /** Tramos activos que voló este avión. */
  tramos: number;
  /** Parte de la venta del avión (USD, centavos por residuo mayor). */
  venta_usd: number;
}

// ===== Balance por avión (réplica sistematizada del Excel "Balance N990GG") =====
// El API calcula TODO el dinero; pyservices SOLO pinta el libro (null = celda
// vacía, nunca 0 falso).

export interface BalanceAvionCobroPayload {
  fecha: string | null;
  /** Monto REAL de la parcialidad en MXN (null = USD sin TC: no convertible).
   *  MULTI-AVIÓN: la parte de ESTA FILA (`parteFilaDeCobro`: parte del
   *  avión por tramo + la parte VuelaTour en la fila que reporta; Σ entre
   *  libros == el depósito). */
  monto_mxn: number | null;
  metodo?: string | null;
  /**
   * Comisión bancaria del cobro a MXN (punto 9 del cliente, 28-ago): MXN
   * directo; USD × (TC del cobro ?? TC de venta); sin TC → null.
   */
  comision_mxn?: number | null;
  /** Cuenta destino del cobro (cobro_vuelo.cuenta_destino). */
  cuenta?: string | null;
  /**
   * Etiqueta HUMANA del método (`etiquetaMetodoCobro`: «Transferencia»,
   * «Efectivo», «Link de pago (Paywise)»…) con el MISMO sufijo de parte que
   * `metodo` en multi-avión; null sin método (6-oct-2026, API 0.0.60,
   * ADITIVO).
   */
  metodo_etiqueta?: string | null;
  /** Nombre de quien REGISTRÓ el cobro (`cobro_vuelo.registrado_por`); null
   *  si no hay o el usuario ya no existe (ADITIVO, 0.0.60). */
  registro?: string | null;
  /**
   * «Cómo se cobró», YA ARMADO por la fuente única `etiquetaCobradoCon`
   * (`common/cobro-etiqueta.util.ts`): «Transferencia → Scotiabank Pesos ·
   * Registró: Itzi», sin cuenta «Efectivo · Registró: Itzi», sin registro
   * «Transferencia → Scotiabank Pesos»; en multi-avión la parte de la fila
   * va al final. null = nada que decir. pyservices lo pinta tal cual en la
   * nota de la celda «COBRO n» (ADITIVO, 0.0.60).
   * COMISIÓN BANCARIA (0.0.65, solo vuelos en la vigencia de
   * `comisiones-avion.util`): con comisión la línea EMPIEZA con «Bruto
   * $20,400.00 · comisión banco 5 % $1,020.00 · neto $19,380.00 · …»
   * (montos de ESTA fila).
   */
  cobrado_con?: string | null;
  /**
   * LO QUE ENTRÓ a la cuenta (6-oct-2026, API 0.0.65, ADITIVO al final):
   * `monto_mxn − comision_mxn` de ESTA fila (null si `monto_mxn` es null).
   * La llave SOLO viaja en vuelos con `fecha_vuelo` ≥
   * `comisiones_al_avion_desde` (en todos sus cobros, con o sin comisión):
   * pyservices pinta la celda «COBRO n MXN» con `neto_mxn` si viene (si no,
   * `monto_mxn`) y `cobrado_real_mxn` de la fila es Σ de estos netos.
   */
  neto_mxn?: number | null;
}

/**
 * Un gasto que COMPONE una celda de costos de la fila del vuelo
 * (OPERACIONES, PILOTO u OTROS) — 13-oct-2026, API 0.0.75, invariante 72
 * («abrir el balance en la celda del gasto» desde Conciliación). METADATO:
 * jamás se suma. `monto_mxn` = lo que ESA celda suma del gasto (la parte
 * op/FBO del desglose IA, o el gasto entero); null con rol 'nota' (TUA o
 * extensión de horario: solo nota) o 'sin_tc' (USD sin T.C.: aún no suma).
 * `gasto_mxn` = el gasto completo, SOLO cuando la celda suma una parte o es
 * nota con monto conocido.
 */
export interface BalanceVinculoGastoPayload {
  id: string;
  rol: 'suma' | 'nota' | 'sin_tc';
  monto_mxn: number | null;
  gasto_mxn?: number | null;
}

export interface BalanceAvionVueloPayload {
  /** Balance GENERAL: la fila se tiñe con el color del avión. */
  avion_color?: string | null;
  /**
   * Llave interna de orden cronológico (ISO): salida planeada más temprana
   * de los tramos del avión de la fila. Solo ordena (individual y
   * consolidado de flota) — pyservices no la pinta.
   */
  orden_ts?: string | null;
  /**
   * Columna CLAVE del libro: «#364» — SOLO el folio desde el 23-oct-2026
   * (API 0.0.105, invariante 106; fuente única `claveLibro`). El nombre
   * completo del cliente, la fecha, la ruta y el consecutivo viajan en sus
   * propias columnas; el ID por cliente («beh05-011026») ya no se imprime.
   */
  clave: string;
  /**
   * Id del vuelo (28-ago): el consolidado de flota deduplica con él el
   * conteo de VUELOS del RESUMEN (un multi-avión es una fila por libro).
   * Solo interno — pyservices no lo pinta.
   */
  vuelo_id?: string;
  folio: string;
  cliente: string | null;
  /**
   * CONSECUTIVO del vuelo dentro de su cliente (`vuelo.consecutivo_cliente`,
   * el «02» de «ana02»; 23-oct-2026, API 0.0.105, invariante 106; ADITIVO,
   * viaja SIEMPRE): null sin la migración 20261013000006 o si no se pudo
   * leer (todo o nada por libro). pyservices lo pinta como columna propia.
   */
  consecutivo_cliente?: number | null;
  estado: string;
  /**
   * true en filas CANCELADO (regla 28-ago tarde): la venta es lo REALMENTE
   * cobrado (cargo por cancelación / anticipo retenido; 100 % del avión, sin
   * partición), nada queda por cobrar y los costos reales se listan igual.
   * total_cotizacion_* viaja solo informativo. pyservices puede rotularla.
   */
  cancelado?: boolean;
  /**
   * true (28-ago) = vuelo AJENO cuyo único tramo de este avión se CANCELÓ y
   * que entra al libro solo por los gastos ligados a ese tramo (factor 0:
   * sin venta, cobros ni horas; la ruta dice "TRAMO CANCELADO (solo
   * gastos)"). Solo informativo para pyservices.
   */
  solo_gastos_tramo_cancelado?: boolean;
  /**
   * Vuelo cubierto por un operador AJENO. Con avión de referencia vive en
   * el libro de ese avión; sin avión, en el libro EXTERNOS del general
   * (regla 28-ago tarde: "un vuelo más"). pyservices pinta la clave en
   * gris/itálica. Su costo del operador va en OPERACIONES (op_detalle).
   */
  es_externo: boolean;
  /** Operador ajeno (texto libre, p. ej. XA-TYV); solo si es_externo. */
  operador_externo?: string | null;
  /** Fecha del vuelo (día Cancún, YYYY-MM-DD). */
  fecha: string | null;
  /** Fin del traslado si el vuelo es multi-día (día Cancún). */
  fecha_fin: string | null;
  ruta: string;
  // Bloque VENTA
  horas_cobradas: number | null;
  tarifa_usd: number | null;
  iva_hr_usd: number | null;
  /**
   * VENTA DEL AVIÓN (regla 28-ago): tiempo + ajuste + IVA proporcional
   * (particionIngresoVuelo). TUAS/extras/pernocta/comisión del vendedor y
   * su IVA quedan FUERA (otros_ingresos_usd). Sin cotización: horas ×
   * tarifa. CANCELADO: lo realmente cobrado (cobrosEnUsd), sin partición.
   * MULTI-AVIÓN (regla B, 28-ago tarde): la PARTE de este avión
   * (`participacion`; Σ partes entre libros == venta del vuelo exacta).
   */
  total_usd: number | null;
  /**
   * Fracción de este avión en la venta del vuelo (regla B): 1 en vuelos de
   * un solo avión; en multi-avión la parte por tramo (horas cobradas,
   * venta, IVA, cobros y por cobrar de la fila ya vienen repartidos).
   */
  participacion?: number;
  /** true = vuelo con tramos en más de un avión (la ruta dice el %). */
  multi_avion?: boolean;
  /**
   * Peso del reparto: 'tramos' = partes iguales por tramo VENDIDO (regla
   * literal del cliente, 28-ago: ida/regreso mitad y mitad; los tramos
   * operativos/ferry no venden), 'unico' = un solo avión. 'tacos' y
   * 'cotizacion' quedan reservados en el tipo: participacionPorAeronave ya
   * no los emite (nunca horas, ni reales ni cotizadas).
   */
  participacion_fuente?: 'tacos' | 'cotizacion' | 'tramos' | 'unico';
  /** IVA de la venta del avión (proporcional). */
  iva_usd: number | null;
  tc_venta: number | null;
  /** Total que paga el CLIENTE (monto_total_usd) — informativo. */
  total_cotizacion_usd?: number | null;
  /** total_cotizacion_usd × TC de venta. */
  total_cotizacion_mxn?: number | null;
  /** avion_usd / total_usd de la partición (1 sin precio); prorratea cobros. */
  venta_factor?: number | null;
  /** Ingreso de VUELATOUR de la fila: TUAS + extras + pernocta + su IVA
   *  (+ redondeo), EXCLUIDO de total_usd. total_usd + otros_ingresos_usd ==
   *  total_cotizacion_usd (no aplica en CANCELADO: 0 — su venta son los
   *  cobros retenidos y la cotización es solo referencia). */
  otros_ingresos_usd?: number | null;
  /** TUA pagado del vuelo (categoría TUAS + parte embebida), MXN. SOLO
   *  informativo (regla 7, 28-ago): no suma en OP ni en ninguna hoja. null si 0. */
  tua_pagado_mxn?: number | null;
  /** true = TC no capturado en la cotización: se usó el TC oficial de
   *  referencia (open.er-api / BCE) del día de la cotización. */
  tc_venta_oficial?: boolean;
  /** Fuente legible del TC oficial de la fila (solo con tc_venta_oficial):
   *  "open.er-api" / "BCE (frankfurter)" / "Banxico FIX (histórico)". */
  tc_venta_oficial_fuente?: string;
  /** Día real del dato del TC oficial (YYYY-MM-DD; ≤ día de la cotización
   *  en fines de semana/festivos). Solo con tc_venta_oficial. */
  tc_venta_oficial_fecha?: string;
  total_mxn: number | null;
  iva_mxn: number | null;
  subtotal_mxn: number | null;
  // Bloque TIEMPO/TACO
  tiempo_vuelo: number | null;
  taco_inicio: number | null;
  taco_fin: number | null;
  /** Salto en la cadena: el taco inicial NO empalma con el final de la fila
   *  anterior del avión (mismo amarillo que el detalle del avión en el panel). */
  salto_taco_inicio?: boolean;
  /** Valor con el que debía empalmar (taco final anterior), para la nota. */
  salto_taco_esperado?: number | null;
  /** Salto INTERNO: un tramo del vuelo no empalma con el anterior (infla
   *  las horas sin romper la cadena entre vuelos). */
  salto_taco_interno?: boolean;
  salto_taco_interno_detalle?: string | null;
  /** Observaciones del equipo (Tacómetros en vivo): líneas formateadas. */
  taco_inicio_obs?: string[];
  taco_fin_obs?: string[];
  // Bloque COSTOS (MXN)
  gas_mxn: number | null;
  gas_litros: number | null;
  gas_precio_litro: number | null;
  op_mxn: number | null;
  piloto_mxn: number | null;
  /** Columna OTROS = FBO + COMISARIATO (13-oct-2026, invariante 63). */
  otros_mxn: number | null;
  permiso_afac_mxn: number | null;
  /**
   * ADITIVO (12-oct-2026, API 0.0.69, invariante 53): la «Aportación AFAC
   * USD/hr» del AVIÓN de la fila (la del libro). En la hoja de vuelos de la
   * FLOTA cada fila trae la de su avión y pyservices escribe PERMISO AFAC
   * (PROVISIÓN) como fórmula por fila. null = avión sin tarifa / EXTERNOS.
   */
  permiso_afac_usd_hr?: number | null;
  costo_total_mxn: number | null;
  tc_costos: number | null;
  /** Desglose por celda (nota de Excel): una línea por gasto, p. ej.
   *  "Comida · Starbucks — $206.00". Vacío = sin nota. */
  gas_detalle?: string[];
  op_detalle?: string[];
  piloto_detalle?: string[];
  otros_detalle?: string[];
  /**
   * ADITIVOS (13-oct-2026, API 0.0.75, invariante 72): los gastos de cada
   * celda, en el orden de `*_detalle` pero NO alineados con él (la nota trae
   * además «Op CUN $x» y el costo del operador externo, que no son gastos).
   * Siempre presentes (vacíos si no hay). En el objeto de la fila van ANTES
   * de `permiso_afac_mxn` (comisiones.spec congela las últimas llaves).
   */
  op_vinculos?: BalanceVinculoGastoPayload[];
  piloto_vinculos?: BalanceVinculoGastoPayload[];
  otros_vinculos?: BalanceVinculoGastoPayload[];
  /**
   * ADITIVO (5-nov-2026, API 0.0.121, invariante 117): true cuando
   * OPERACIONES carga el costo COTIZADO del operador externo porque aún no
   * hay gasto que lo cubra (ni marcado como pago al operador ni
   * coincidente). pyservices pinta la celda en ámbar y la nota (ya en
   * `op_detalle`) dice «ESTIMADO». Ausente o false ⇒ nada cambia.
   */
  costo_operador_estimado?: boolean;
  // Bloque INDICADORES USD e IVA
  costo_usd: number | null;
  costo_usd_siva: number | null;
  iva_pagado_usd: number | null;
  iva_pagado_mxn: number | null;
  /** null solo en una fila COMPARTIDA sin participación en la venta. */
  remanente_mxn: number | null;
  dif_iva_mxn: number | null;
  /** SIEMPRE null (regla A, 28-ago tarde; se conserva por compatibilidad de
   *  shape). Las comisiones que el avión SÍ absorbe desde
   *  `comisiones_al_avion_desde` viajan en `comisiones_mxn` (API 0.0.65). */
  comision_vendedor_mxn: number | null;
  ganancia_mxn: number | null;
  ganancia_usd: number | null;
  costo_hr_usd: number | null;
  costo_hr_usd_siva: number | null;
  // Bloque STATUS DE COBROS
  status_cobro: string;
  cobros: BalanceAvionCobroPayload[];
  /** Lo cobrado que cuenta para el AVIÓN (cobrosEnUsd → cobradoParteAvion
   *  → parte multi-avión → × TC de venta). */
  cobrado_mxn: number | null;
  /** Σ parcialidades REALES en MXN (sin prorratear entre avión/VuelaTour);
   *  en multi-avión, la parte de ESTA FILA del MXN real del vuelo
   *  (`parteFilaDeCobro`: parte del avión por tramo + la parte VuelaTour en
   *  la fila que reporta; una sola partición; las líneas de `cobros` suman
   *  exactamente esto). Difiere de cobrado_mxn en filas repartidas (caminos
   *  USD vs MXN distintos a propósito; la fila que reporta lleva además lo
   *  cobrado de VuelaTour). Desde el API 0.0.65, en vuelos de la vigencia de
   *  `comisiones_al_avion_desde` es Σ `cobros[].neto_mxn` (lo que ENTRÓ:
   *  bruto − comisión bancaria); antes, Σ brutos como siempre. */
  cobrado_real_mxn?: number | null;
  /** total_mxn − cobrado_mxn TAL CUAL (semántica del libro): NEGATIVO =
   *  sobrecobro o cobros en un vuelo sin TC/sin precio — se muestra, no se
   *  topa en 0. */
  por_cobrar_mxn: number | null;
  por_cobrar_usd: number | null;
  /**
   * GANANCIA USD ANTES DE COMISIONES de la fila (19-oct-2026, API 0.0.98,
   * invariante 96; ADITIVA): solo en filas con COMISIONES. Con
   * `usd_por_gasto`, pyservices la escribe como VALOR en la hoja del
   * general (que no pinta COMISIONES) en vez de «REMANENTE ÷ T.C.».
   */
  ganancia_antes_comisiones_usd?: number | null;
  /**
   * Columna «FACTURA VUELATOUR» de la hoja PRINCIPAL (30-sep-2026, API
   * 0.0.45, ADITIVO; pedido de Marie para Ale: «se ocupa que diga el num de
   * factura que nosotros emitimos del servicio»). Folio de la factura del
   * SERVICIO emitida al cliente, con la FUENTE ÚNICA
   * `etiquetasFacturaDeVuelos` (CFDI timbrado vivo → facturas EMITIDAS
   * vigentes «A-0424» → `vuelo.factura_folio` tecleado → etiqueta del
   * estatus → desde el 13-oct-2026 (invariante 60) «Pendiente de factura»
   * si algún cobro exige factura o hay solicitud viva / «No lleva factura»
   * si hay cobros y ninguno exige → `null` = SIN COBROS), la MISMA que
   * «otros movimientos» y el Libro Dinero.
   * Es del VUELO: todas sus filas llevan la misma etiqueta (multi-avión,
   * CANCELADO y «solo gastos» incluidos). pyservices la pinta al final de
   * STATUS DE COBROS, sin sumar en TOTALES; uno viejo la ignora.
   */
  factura_vuelatour: string | null;
  /**
   * EXTENSIÓN DE HORARIO PAGADA del vuelo, MXN (1-oct-2026, API 0.0.47,
   * ADITIVO): la parte «extensión y/o antelación de horario» de las facturas
   * de aeródromo (conceptos IA o, sin ellos, el respaldo por TEXTO de las
   * notas — `partesDeGasto`). Traslado al cliente como el TUA: SOLO nota en
   * OPERACIONES («Extensión de horario (IVA incluido) $X**»), no suma en
   * OPERACIONES ni en OTROS ni en la cascada. La llave SOLO viaja cuando la
   * fila tiene extensión (≠ 0): sin extensiones el payload es byte-idéntico
   * y pyservices pinta el pie ** de siempre.
   */
  extension_pagada_mxn?: number | null;
  /**
   * COMISIONES A CARGO DEL AVIÓN (6-oct-2026, API 0.0.65, ADITIVOS al
   * final; fuente única `common/comisiones-avion.util.ts`). Las CUATRO
   * llaves SOLO viajan en filas de un AVIÓN (no el libro EXTERNOS) con
   * participación en la venta y `fecha_vuelo` ≥ `comisiones_al_avion_desde`;
   * sin ellas la fila es la de siempre (ganancia = remanente).
   * - `comisiones_mxn`: parte del avión de la comisión bancaria de los
   *   cobros (comisión × el MISMO factor que prorratea el cobro al avión;
   *   solo en la vigencia) + los pagos «Comisión del vendedor (avión)»
   *   (desde el 0.0.74, invariante 61: Σ de esos gastos ligados al vuelo ×
   *   la parte del avión, con el vuelo COMPLETADO o CANCELADO con cobros
   *   retenidos, en cualquier fecha; hasta el 0.0.73 era la PROVISIÓN =
   *   comisión + IVA cotizados al K). null = sin comisiones (celda vacía).
   *   `ganancia_mxn` = round2(remanente − comisiones_mxn). Desde el 0.0.74
   *   las llaves viajan también en filas ANTERIORES a la vigencia que
   *   absorben un pago «(avión)» (con `comision_banco_avion_mxn` en 0).
   * - `comisiones_detalle`: nota de la celda COMISIONES (una línea por
   *   concepto; con más de uno, primero «N conceptos»).
   * - `comision_banco_avion_mxn` / `comision_vendedor_real_mxn`: las dos
   *   partes (0 si no hay); `comisiones_mxn` = su suma.
   * - `comision_vendedor_prov_mxn`: SIEMPRE 0 desde el 0.0.74 (ya no hay
   *   provisión; compat de forma — retirar en un lote futuro).
   */
  comisiones_mxn?: number | null;
  comisiones_detalle?: string[];
  comision_banco_avion_mxn?: number;
  comision_vendedor_prov_mxn?: number;
  /**
   * ADITIVOS (13-oct-2026, API 0.0.74, invariante 61), junto con las llaves
   * de arriba: la parte de ESTE avión de los gastos «Comisión del vendedor
   * (avión)» que absorbe, en MXN (0 si no los absorbe), y cuántos pagos
   * «(avión)» absorbió (0 = no absorbió, aunque haya gastos: VuelaTour los
   * paga en «otros movimientos»). Viajan también en filas ANTERIORES a la
   * vigencia que absorben un pago «(avión)». La «(VuelaTour)» nunca entra.
   */
  comision_vendedor_real_mxn?: number;
  comision_vendedor_real_pagos?: number;
  /**
   * CIERRE DE MES (16-oct-2026, API 0.0.88, invariante 89; ADITIVOS, solo
   * con la migración `20261016000004`): texto YA armado para la columna
   * ESTADO («Pasa a octubre 2026 (pendiente de cobro: cobrado $0.00 de
   * $36,632.89 MXN)» / «Viene de septiembre 2026» / «Pendiente de cobro:
   * pasará a octubre 2026 al cerrar»), `fila_sombra` = fila del mes de
   * ORIGEN de un diferido (horas reales, TODO el dinero en null) y los meses
   * 'YYYY-MM' del diferimiento.
   */
  cierre_marca?: string | null;
  fila_sombra?: boolean;
  diferido_a?: string | null;
  diferido_de?: string | null;
}

export interface BalanceAvionTotalesPayload {
  horas_cobradas: number;
  tiempo_vuelo: number;
  total_mxn: number;
  iva_mxn: number;
  subtotal_mxn: number;
  gas_mxn: number;
  gas_litros: number;
  op_mxn: number;
  piloto_mxn: number;
  otros_mxn: number;
  permiso_afac_mxn: number;
  costo_total_mxn: number;
  remanente_mxn: number;
  dif_iva_mxn: number;
  comision_vendedor_mxn: number;
  ganancia_mxn: number;
  ganancia_usd: number;
  cobrado_mxn: number;
  por_cobrar_mxn: number;
  por_cobrar_usd: number;
  /** Promedio simple de los TC de costos (Z) no nulos del periodo. */
  tc_promedio: number | null;
  /** Promedio de costo por hora volada (AN) SOLO sobre no nulos. */
  costo_hr_prom_usd: number | null;
  /**
   * Ingreso de VUELATOUR del periodo (regla 28-ago): TUAS + extras +
   * pernocta cobrados + su IVA, EXCLUIDOS de las filas. Cuadre: Σ
   * filas.total_usd + otros_ingresos_usd == Σ monto_total_usd de los vuelos
   * propios con precio. Va a la pestaña "Otros movimientos" del general.
   */
  otros_ingresos_usd: number | null;
  /** Σ cobrado_real_mxn de las filas (parcialidades tal cual). */
  cobrado_real_mxn?: number | null;
  /** Σ total_cotizacion_mxn de las filas (total del cliente en MXN). */
  total_cotizacion_mxn?: number | null;
  /** Σ tua_pagado_mxn: informativo, NO resta en ninguna hoja ni cascada.
   *  null cuando no hubo TUA pagado (celda vacía, no "$0"). */
  tua_pagado_mxn?: number | null;
  /** Σ comisiones bancarias convertibles de los cobros de las filas. */
  comision_banco_mxn?: number | null;
  /** Σ extension_pagada_mxn de las filas (1-oct-2026, ADITIVO): informativo,
   *  NO resta en ninguna hoja ni cascada. La llave SOLO viaja cuando la suma
   *  ≠ 0 (sin extensiones, totales byte-idénticos). */
  extension_pagada_mxn?: number | null;
  /**
   * Σ de las filas (6-oct-2026, API 0.0.65, ADITIVOS): COMISIONES y sus dos
   * partes. Las tres llaves SOLO viajan si alguna fila del libro trae las
   * comisiones (vuelos en la vigencia de `comisiones_al_avion_desde`); sin
   * ellas los totales son byte-idénticos. `ganancia_mxn` / `ganancia_usd` ya
   * son la Σ de las filas DESPUÉS de comisiones.
   */
  comisiones_mxn?: number | null;
  comision_banco_avion_mxn?: number | null;
  /** SIEMPRE 0 desde el API 0.0.74 (invariante 61; compat de forma). */
  comision_vendedor_prov_mxn?: number | null;
  /**
   * ADITIVO (13-oct-2026, API 0.0.74, invariante 61): Σ de las filas de
   * `comision_vendedor_real_mxn` (libro, `aviones[]` y consolidado) — los
   * pagos «Comisión del vendedor (avión)» que absorben los aviones — junto
   * con las llaves de arriba.
   */
  comision_vendedor_real_mxn?: number | null;
}

export interface BalanceAvionGastoFilaPayload {
  fecha: string | null;
  /** Categoría del gasto (etiqueta amable es-MX) — columna CATEGORÍA de las
   *  hojas de gastos (29-ago-2026). null = API sin el dato. */
  categoria?: string | null;
  detalle: string;
  /**
   * Columna **PAGO** de la hoja "combustible" del balance por avión
   * (11-sep-2026): forma de pago del gasto ya en etiqueta amable es-MX
   * ("Efectivo", "Transferencia", "Tarjeta corporativa ****1234" —
   * `etiquetaMedioPago`, espejo de `MEDIO_PAGO_LABELS` del panel). El
   * cliente concilia las cargas contra el estado de cuenta del banco.
   * `null` = gasto sin medio capturado → celda VACÍA (nunca un default).
   * El API la manda en TODAS las hojas ledger; el renderer la pinta hoy
   * solo en "combustible". Opcional por skew de deploy (pyservices
   * viejo/API nueva y viceversa).
   */
  pago?: string | null;
  /** null = moneda extranjera sin TC (no convertible; va a pendientes). */
  monto_mxn: number | null;
  moneda_original: string | null;
  monto_original: number | null;
  /** Litros de la carga (solo hoja "combustible"). */
  litros?: number | null;
  /** Balance GENERAL: la fila se tiñe con el color del avión. */
  avion_color?: string | null;
  /**
   * Matrícula del avión de la fila (hoja "combustible" del GENERAL, 28-ago):
   * pyservices agrupa la hoja en SECCIONES por matrícula con subtotal.
   */
  matricula?: string | null;
  /** Movimiento de cardex ligado (solo hoja "refacciones", 29-ago): el
   *  GENERAL lo usa para el costo de la salida; pyservices lo ignora. */
  inventario_movimiento_id?: string | null;
  /**
   * INTERNO (solo hoja "refacciones", 25-sep-2026, API 0.0.36): `tc_gasto`
   * del gasto de ESTA fila, adjuntado por índice junto a
   * `inventario_movimiento_id`. El GENERAL convierte el costo de la salida
   * con el MISMO T.C. con que la fila convirtió la venta (este, o el
   * promedio del libro). pyservices lo ignora (`extra="ignore"`).
   */
  tc_gasto?: number | null;
  /**
   * T.C. con el que el API convirtió `monto_original` a `monto_mxn` (el
   * `tc_gasto` del gasto o, sin él, el T.C. de las hojas —promedio del
   * periodo u oficial del cierre en un avión sin vuelos—), EXACTAMENTE el
   * número que multiplicó (sin re-redondear: pyservices lo cita en la
   * fórmula). null = gasto en MXN o sin ningún T.C. (`monto_mxn` null).
   * Hoy viaja SOLO en la hoja «permisos» (decisión del cliente
   * 13-oct-2026, invariante 59): pyservices pinta la columna T.C. y
   * MONTO MXN = ROUND(MONTO ORIGINAL × T.C., 2). Opcional por skew (un
   * pyservices previo lo ignora; un API previo no lo manda).
   */
  tc_aplicado?: number | null;
  /** Solo hoja "refacciones" del GENERAL (29-ago): costo de la salida (el
   *  guardado en su fila: último precio de compra) y VENTA al avión (= monto
   *  del gasto). pyservices pinta GANANCIA = venta − costo. */
  costo_mxn?: number | null;
  venta_mxn?: number | null;
  /**
   * ADITIVO (13-oct-2026, API 0.0.75, invariante 72): el gasto de la fila
   * (en un parcial del reparto manual, el del gasto PADRE). Metadato para
   * marcar la celda en la vista en pantalla; jamás se suma.
   */
  gasto_id?: string | null;
  /** ADITIVO (invariante 72): la fila es la parte de un reparto manual o su remanente. */
  gasto_parte?: 'reparto' | 'remanente';
}

export interface BalanceAvionHojaGastosPayload {
  filas: BalanceAvionGastoFilaPayload[];
  total_mxn: number;
  /** total_mxn al TC promedio del periodo (null = sin TC en el periodo). */
  usd: number | null;
  /** usd / horas voladas del periodo. */
  usd_hr: number | null;
  /**
   * true = cada fila trae `tc_aplicado` y pyservices puede pintar la
   * columna T.C. con MONTO MXN como fórmula (13-oct-2026, invariante 59).
   * Solo la hoja «permisos» la lleva (opción `tcPorFila` de `buildHoja`);
   * opcional por skew (un pyservices previo la ignora; un API previo no la
   * manda ⇒ hoja de siempre).
   */
  tc_por_fila?: boolean;
}

/**
 * Fila de la hoja «Otros ingresos» de un avión (13-oct-2026, API 0.0.75,
 * invariante 67): un ingreso registrado en Ingresos (ING-n) y ASIGNADO a ese
 * avión. Pesos con la fuente única `filaLibroDeIngreso` (MXN directo; USD ×
 * su `tc_usd_mxn` PROPIO): `ingreso_mxn` / `comision_mxn` (null sin
 * comisión) / `neto_mxn` = remanente. `tc_aplicado`: USD ⇒ el `tc_usd_mxn`
 * EXACTO (sin redondear: pyservices lo cita en la fórmula); MXN ⇒ null.
 * `detalle` = clave · descripción · cliente|pagador · 'vuelo #n'.
 * `ingreso_id` viaja para el futuro vínculo celda → registro (punto 5).
 * `matricula` y `avion_color` SOLO en el consolidado FLOTA (ahí el detalle
 * llega con «MATRÍCULA · » al frente).
 */
export interface BalanceAvionOtroIngresoFilaPayload {
  ingreso_id: string;
  clave: string;
  fecha: string;
  categoria: string;
  detalle: string;
  moneda_original: 'MXN' | 'USD';
  monto_original: number;
  tc_aplicado: number | null;
  ingreso_mxn: number | null;
  comision_mxn: number | null;
  neto_mxn: number | null;
  cuenta: string;
  notas: string | null;
  /**
   * ADITIVOS (14-oct-2026, API 0.0.77, invariante 67; conversión ÚNICA por
   * ingreso, la MISMA del reparto y del tablero): `tc_usd` = el T.C. EXACTO
   * con que se dividió el NETO MXN (MXN; USD ⇒ null), `neto_usd` = el NETO en
   * USD (`usdDeIngresoAvion`; null = MXN sin T.C.), `tc_usd_origen` = de
   * dónde salió el T.C. y `tc_usd_nota` = el comentario de la celda (oficial
   * del día o gasto ligado; null en los demás). Opcionales por skew (un API
   * ≤ 0.0.76 no las manda).
   */
  tc_usd?: number | null;
  neto_usd?: number | null;
  tc_usd_origen?: 'PROPIO' | 'GASTO_LIGADO' | 'OFICIAL_DEL_DIA' | null;
  tc_usd_nota?: string | null;
  matricula?: string;
  avion_color?: string | null;
}

/**
 * Hoja «Otros ingresos» de un avión (13-oct-2026, API 0.0.75, invariante
 * 67). `total_mxn` = round2(Σ neto MXN). Desde el 0.0.77 (decisión del
 * cliente del 14-oct-2026) `usd` = TOTAL USD que SUMA en la cascada =
 * round2(Σ `neto_usd` de las filas) —cada ingreso convertido por separado
 * con `usdDeIngresoAvion`, ya no el total ÷ el T.C. de las hojas de
 * gastos—: alguna fila sin NETO USD ⇒ null; vacía ⇒ 0. En el consolidado
 * FLOTA: Σ de los libros con filas (null se PROPAGA). `usd_por_ingreso:
 * true` (ÚLTIMA llave, SIEMPRE desde el 0.0.77) = pyservices pinta las
 * columnas T.C. A USD / NETO USD y C5 = ROUND(SUM(K),2); sin ella (API
 * ≤ 0.0.76) la hoja de siempre.
 */
export interface BalanceAvionHojaOtrosIngresosPayload {
  filas: BalanceAvionOtroIngresoFilaPayload[];
  total_mxn: number;
  usd: number | null;
  usd_por_ingreso?: true;
}

/** Hoja "combustible" (26-ago-2026): el gas del avión POR MES, con litros. */
export interface BalanceAvionHojaCombustiblePayload extends BalanceAvionHojaGastosPayload {
  litros_total: number;
  /** total_mxn / litros_total (null si no hay litros capturados). */
  precio_litro_prom: number | null;
}

export interface BalanceAvionSocioPayload {
  nombre: string;
  porcentaje: number;
  monto_usd: number | null;
  /**
   * ADITIVO (18-oct-2026, API 0.0.94, invariante 92): round2(pct/100 ×
   * `utilidad_cobrada_mxn`) — lo que se le transfiere en PESOS; null si la
   * utilidad cobrada en pesos es null. Va después de `monto_usd`.
   */
  monto_mxn?: number | null;
  /**
   * ADITIVO (6-oct-2026, API 0.0.59): `usuario.es_empresa` del socio — la
   * propia empresa (Aero Charter Cancún) como socia del avión. El general
   * cita ESA celda MONTO USD en el bloque «VUELATOUR (empresa)» de la hoja
   * «balance». Siempre viaja (true/false); un pyservices viejo la ignora.
   */
  es_empresa?: boolean;
  /**
   * ADITIVOS (20-oct-2026, invariante 99): su parte de la utilidad cobrada
   * ANTES de la reserva (`utilidad_*`), su parte de la reserva de overhaul
   * del periodo (`reserva_*`; «cuánto debe guardar») y si se le descuenta
   * (`descuenta_reserva` ⇒ `monto_* = utilidad_* − reserva_*`). Sin reserva,
   * `reserva_* = 0` y `monto_* = utilidad_*`.
   */
  utilidad_usd?: number | null;
  utilidad_mxn?: number | null;
  reserva_usd?: number;
  reserva_mxn?: number | null;
  descuenta_reserva?: boolean;
  /**
   * ENTREGAS A SOCIOS (21-oct-2026, invariante 100; ADITIVAS, SOLO con la
   * cuenta corriente de los socios disponible — sin la migración
   * `20261020000006` no viajan, jamás un 0 inventado): lo YA entregado a
   * este socio «por este avión» en los meses del periodo (entregas VIVAS de
   * `reparto_pago` con `aeronave_id` = el avión y mes acreditado = `periodo`
   * ?? mes de `fecha_pago`, la regla de la pantalla por avión del reparto),
   * EN PESOS (`entregado_mxn` = Σ `monto_mxn`, lo que descuenta del saldo),
   * el USD informativo (`entregado_usd` = Σ `monto_usd`), el conteo y lo
   * que FALTA por entregar: `por_entregar_mxn` = round2(`monto_mxn` −
   * `entregado_mxn`) (null si `monto_mxn` es null; NEGATIVO = se le
   * adelantó). Un socio que recibió entregas y ya no está vigente en
   * `aeronave_socio` viaja como renglón con porcentaje 0 y montos 0 (solo si
   * tiene entregas), para que ese dinero no desaparezca del libro.
   */
  entregado_mxn?: number;
  entregado_usd?: number;
  entregas?: number;
  por_entregar_mxn?: number | null;
  /**
   * VUELOS PAGADOS CON UTILIDADES (23-nov-2026, API 0.0.148, invariante 143;
   * ADITIVAS, SOLO cuando el avión tiene alguno en el periodo): de lo
   * «entregado», cuánto fue un vuelo que el socio pagó con sus utilidades
   * (`vuelos_utilidades_mxn`) y cuánto dinero de verdad
   * (`entregado_efectivo_*` = entregado − vuelos). `entregado_mxn` y
   * `por_entregar_mxn` NO cambian de significado (siguen netos de todo).
   */
  vuelos_utilidades_mxn?: number;
  entregado_efectivo_mxn?: number;
  entregado_efectivo_usd?: number;
}

/** Un vuelo pagado con utilidades, en el detalle del balance de su avión. */
export interface BalanceVueloUtilidadesPayload {
  folio: number | null;
  /** Día Cancún del VUELO. */
  fecha: string | null;
  socio: string;
  /** Matrícula del avión que VOLÓ (puede no ser el de las utilidades). */
  matricula: string | null;
  cliente: string | null;
  monto_mxn: number;
}

/** Participación de la EMPRESA como socia de UN avión (bloque VUELATOUR). */
export interface BalanceEmpresaParticipacionPayload {
  matricula: string;
  /** Nombre del socio-empresa tal cual viaja en `balance.socios`. */
  socio: string;
  porcentaje: number;
  /** = `monto_usd` de ese socio en el bloque del avión (utilidad COBRADA × %). */
  monto_usd: number | null;
  /** ADITIVO (18-oct-2026, invariante 92): el `monto_mxn` de ese socio. */
  monto_mxn?: number | null;
}

/**
 * Un vuelo del libro EXTERNOS en el resumen «a un lado» del bloque
 * VUELATOUR (27-oct-2026, API 0.0.112, invariante 112): las celdas de SU
 * fila del libro, tal cual (clave, operador, estado y su dinero).
 */
export interface BalanceEmpresaExternoVueloPayload {
  clave: string;
  folio: string;
  fecha: string | null;
  cliente: string | null;
  /** Operador ajeno (texto libre del vuelo); null si no se capturó. */
  operador: string | null;
  estado: string;
  cancelado: boolean;
  ruta: string;
  /** VENTA MXN de la fila (lo cotizado al T.C. de su vuelo; cancelado: lo cobrado). */
  ingreso_mxn: number | null;
  /** round2(venta − ganancia de la fila): operaciones (pago al operador) y comisiones. */
  gastos_mxn: number | null;
  /** GANANCIA MXN de la fila. */
  utilidad_mxn: number | null;
  por_cobrar_mxn: number;
  status_cobro: string;
  ingreso_usd: number | null;
  gastos_usd: number | null;
  utilidad_usd: number | null;
}

/**
 * VUELOS CON AVIONES EXTERNOS en el bloque «VUELATOUR (empresa)»
 * (27-oct-2026, API 0.0.112, invariante 112). Pedido del cliente: «me falta
 * en el balance de VuelaTour los vuelos con aviones externos … que sea
 * claro cuánto dejaron de ingreso, cuánto de gastos y al final la utilidad,
 * y un resumen a un lado de cuántos fueron». Lo arma la fuente única PURA
 * `aircraft/balance-empresa.util.ts#externosParaEmpresa` con el libro
 * EXTERNOS que el general YA calculó: ingreso = su VENTA (fila TOTALES),
 * utilidad = su UTILIDAD DESPUÉS DE GASTOS, gastos = lo que hay entre las
 * dos. `null` = una fila o una hoja del libro sin pesos (jamás un 0 falso).
 */
export interface BalanceEmpresaExternosPayload {
  /** Vuelos del libro con dinero en el periodo (sin sombras), cancelados incluidos. */
  vuelos: number;
  cancelados: number;
  /** Operadores distintos, en orden de aparición. */
  operadores: string[];
  ingreso_mxn: number | null;
  gastos_mxn: number | null;
  /** = `balance.utilidad_despues_mxn` del libro EXTERNOS; SUMA en `resultado_mxn`. */
  utilidad_mxn: number | null;
  /** Informativo (ya incluido en la utilidad): `totales.por_cobrar_mxn` del libro. */
  por_cobrar_mxn: number;
  /** Parte de `gastos_mxn` fuera de las filas (combustible, permisos y otras hojas del libro); 0 sin ellas. */
  hojas_mxn: number | null;
  ingreso_usd: number | null;
  gastos_usd: number | null;
  /** = `balance.utilidad_despues_usd` del libro; SUMA en `resultado_usd`. */
  utilidad_usd: number | null;
  por_cobrar_usd: number;
  hojas_usd: number | null;
  /** Una fila por vuelo, en el orden del libro. */
  detalle: BalanceEmpresaExternoVueloPayload[];
  /** Claves de los vuelos sin pesos (sin T.C.): dejan ingreso, gastos, utilidad y RESULTADO vacíos. */
  sin_pesos: string[];
  /** Base de las tres líneas, lista para la nota del bloque. */
  nota: string;
}

/**
 * Bloque «VUELATOUR (empresa)» al final de la hoja «balance» del Balance
 * GENERAL (6-oct-2026, API 0.0.59). Lo arma la fuente única PURA
 * `aircraft/balance-empresa.util.ts#armarBalanceEmpresa`; pyservices solo
 * pinta (fórmulas donde reproducen estos números). Todo en USD; `null` =
 * no se puede afirmar el número (falta un T.C. o una utilidad del avión) —
 * jamás un 0 falso.
 */
export interface BalanceEmpresaBloquePayload {
  /** Socios `es_empresa` de cada bloque de avión, en el orden de `aviones`. */
  participaciones: BalanceEmpresaParticipacionPayload[];
  /** round2(Σ participaciones.monto_usd); 0 sin participaciones; null si alguna es null. */
  participacion_usd: number | null;
  /**
   * Σ `ingreso_mxn` de «otros movimientos» (filas + sueltas) ÷ el T.C. de
   * cada fila. BASE: lo COTIZADO de los vuelos del periodo no cancelados
   * (COTIZADO y RESERVA incluidos), no lo cobrado — ver
   * `ingresos_por_cobrar_usd`.
   */
  ingresos_propios_usd: number | null;
  /**
   * Σ `egreso_mxn` de «otros movimientos» (filas + sueltas) ÷ el T.C. de
   * cada fila: pago al vendedor, TUAs pagadas, extensión de horario,
   * comisión bancaria y gastos sueltos (todo lo que la hoja resta).
   */
  pagos_vendedor_usd: number | null;
  /** EXACTAMENTE el TOTAL USD de la hoja «otros gastos» (`gastos_empresa.usd`). */
  otros_gastos_empresa_usd: number | null;
  /** T.C. con que se convirtieron «otros gastos» y la tienda (= `tc_promedio`). */
  tc_usado: number | null;
  /** `inventario.total_utilidad_mxn` ÷ `tc_usado`; null sin inventario. */
  tienda_utilidad_usd: number | null;
  /** round2(participación + ingresos − pagos − otros gastos + tienda). */
  resultado_usd: number | null;
  /** T.C. promedio de la flota (fila TOTALES de la hoja maestra). */
  tc_promedio: number | null;
  /** Base de cada línea, lista para la nota del bloque. */
  nota: string;
  /** Filas de «otros movimientos» que no se pudieron llevar a USD. */
  movimientos_sin_tc: number;
  /**
   * ADITIVO (revisión 6-oct-2026), INFORMATIVO: parte de VuelaTour de los
   * vuelos del periodo AÚN POR COBRAR (USD) — ya incluida en
   * `ingresos_propios_usd` (lo cotizado); NO se resta del resultado. Misma
   * lectura que el por cobrar del avión: `cobrosEnUsd` con el K del vuelo,
   * `cobradoParteVuelatour` y la tolerancia de `pendienteCobro`.
   */
  ingresos_por_cobrar_usd?: number;
  /** ADITIVO: vuelos con parte de VuelaTour por cobrar (> 0). */
  vuelos_por_cobrar?: number;
  /**
   * ADITIVAS (18-oct-2026, API 0.0.94, invariante 92): el bloque EN PESOS,
   * con las MISMAS fuentes en su columna MXN (ningún T.C.). `null` se
   * propaga como en USD. `nota_pesos` = la base en pesos (la `nota` sigue
   * explicando el USD).
   */
  participacion_mxn?: number | null;
  ingresos_propios_mxn?: number | null;
  pagos_vendedor_mxn?: number | null;
  otros_gastos_empresa_mxn?: number | null;
  tienda_utilidad_mxn?: number | null;
  resultado_mxn?: number | null;
  nota_pesos?: string;
  /**
   * VUELOS CON AVIONES EXTERNOS (27-oct-2026, API 0.0.112, invariante 112;
   * ADITIVA, ÚLTIMA llave): lo que dejaron los vuelos del libro EXTERNOS
   * del periodo (operador ajeno SIN avión de la flota), ya calculado por ese
   * libro. Su `utilidad_*` YA SUMA en `resultado_*`. Solo viaja cuando el
   * general tiene libro EXTERNOS con actividad; sin él, el bloque de
   * siempre byte a byte. Un pyservices previo la ignora.
   */
  externos?: BalanceEmpresaExternosPayload;
  /**
   * LA TIENDA LLEVA SU PROPIO BALANCE (10-dic-2026, API 0.0.159, invariante
   * 153; ADITIVA): `true` = la utilidad de la tienda NO entra a este bloque
   * (`tienda_utilidad_*` van null) y pyservices no pinta su línea ni su
   * término en la fórmula del RESULTADO. Solo viaja en `true`.
   */
  tienda_aparte?: true;
}

export interface BalanceAvionBalancePayload {
  utilidad_antes_usd: number;
  /** "Gasto de combustible" del mes (hoja combustible al TC promedio). */
  combustible_usd?: number | null;
  /** Total USD de la lista `gastos_indirectos`. Desde el 2-sep-2026 el
   *  libro INDIVIDUAL pinta UNA sola fila "(−) GASTOS INDIRECTOS USD" =
   *  gastos_indirectos_usd + otros_usd (la suma la hace pyservices; el API
   *  NO la precalcula: cada lista resta UNA vez en utilidad_despues_usd). */
  gastos_indirectos_usd: number | null;
  /** Hoja "refacciones" (29-ago): salidas de inventario, ANTES dentro de
   *  Gastos Indirectos — indirectos + refacciones == lo de antes (la
   *  utilidad no cambia). Opcional por skew de deploy. */
  refacciones_usd?: number | null;
  /** Total USD de la lista `otros_gastos` (administrativos de la empresa
   *  repartidos a mano a este avión). Sigue viajando APARTE: el general lo
   *  cita en el comentario de su fila "(−) GASTOS INDIRECTOS USD" y pinta
   *  su detalle en "repartidos a aviones"; el individual ya lo lleva
   *  sumado en esa misma fila. Restarlo además de gastos_indirectos_usd
   *  fuera de la cascada cuenta doble. */
  otros_usd: number | null;
  permisos_usd: number | null;
  utilidad_despues_usd: number | null;
  por_cobrar_usd: number;
  utilidad_cobrada_usd: number | null;
  socios: BalanceAvionSocioPayload[];
  /**
   * ADITIVO (7-oct-2026, API 0.0.66) — SOLO si alguna fila de avión del
   * libro cae en la vigencia de `comisiones_al_avion_desde` (sin ella no
   * viaja: payload byte-idéntico). Las COMISIONES (banco + vendedor; el
   * vendedor = su pago REAL capturado desde el 0.0.74, invariante 61) que
   * ESTE avión absorbe en el periodo, en USD: Σ por vuelo de
   * `comisionesDelVuelo(...).total_usd`, la MISMA cifra por vuelo que el
   * reparto a socios (`ingresos.comisiones_venta_usd`); el total coincide
   * con el reparto salvo la comisión bancaria de anticipos de vuelos aún no
   * realizados (el balance cuenta su cobro; el reparto no lee el vuelo).
   * Solo filas cuya ganancia USD restó comisiones.
   */
  comisiones_usd?: number;
  /**
   * ADITIVO (7-oct-2026, API 0.0.66), junto con `comisiones_usd`:
   * round2(`utilidad_antes_usd` + `comisiones_usd`) — la línea «UTILIDAD
   * ANTES DE GASTOS USD (antes de comisiones)» de la cascada del GENERAL,
   * cuya hoja de vuelos ya no pinta la columna COMISIONES. round2(antes −
   * comisiones) == `utilidad_antes_usd` al centavo; después, cobrada y
   * socios no cambian.
   */
  utilidad_antes_comisiones_usd?: number;
  /**
   * ADITIVO (13-oct-2026, API 0.0.75, invariante 67): = `otros_ingresos_avion.usd`
   * del libro (la hoja «Otros ingresos» del avión). `utilidad_despues_usd`
   * YA lo SUMA (línea «(+) OTROS INGRESOS USD», entre «(−) PERMISOS USD» y
   * «UTILIDAD DESPUÉS DE GASTOS USD»); null se propaga. Viaja SIEMPRE junto
   * con la hoja (0 sin ingresos), como ÚLTIMA llave del bloque. OJO: NO es
   * `otros_ingresos_usd` de los vuelos/totales (TUAs/extras de VuelaTour).
   */
  otros_ingresos_avion_usd?: number | null;
  /**
   * ADITIVAS (18-oct-2026, API 0.0.94, invariante 92) — la MISMA cascada EN
   * PESOS, con las celdas MXN de cada hoja (null si alguna fila de la hoja
   * no tiene pesos; null se propaga). Viajan siempre en los libros de avión;
   * pyservices las pinta como columna principal solo con `balance_en_pesos`.
   * `comisiones_mxn` y `utilidad_antes_comisiones_mxn` SOLO cuando viaja
   * `comisiones_usd`.
   */
  utilidad_antes_mxn?: number;
  combustible_mxn?: number | null;
  gastos_indirectos_mxn?: number | null;
  refacciones_mxn?: number | null;
  otros_mxn?: number | null;
  permisos_mxn?: number | null;
  otros_ingresos_avion_mxn?: number | null;
  utilidad_despues_mxn?: number | null;
  por_cobrar_mxn?: number;
  utilidad_cobrada_mxn?: number | null;
  /**
   * RESERVA DE OVERHAUL INFORMATIVA (19-oct-2026, API 0.0.98, invariante
   * 96; ADITIVAS, nunca en EXTERNOS): lo que el avión debe aportar para el
   * overhaul de sus motores en el periodo (horas voladas × Σ USD/hr de sus
   * motores, la MISMA cuenta del reparto). Desde el 9-nov-2026 (invariante
   * 125) RESTA en la cascada (`reserva_overhaul_en_cascada`); del 19-oct al
   * 6-nov solo se informaba en un bloque aparte. En pesos al T.C. oficial
   * del cierre (null sin dato; 0 si la reserva es 0).
   */
  reserva_overhaul_usd?: number;
  reserva_overhaul_mxn?: number | null;
  reserva_overhaul_horas_hr?: number;
  reserva_overhaul_usd_hr?: number;
  reserva_overhaul_motores?: number;
  reserva_overhaul_tc?: number | null;
  reserva_overhaul_tc_dia?: string | null;
  /** Voló horas y el avión no tiene tarifa de reserva configurada. */
  reserva_overhaul_incompleta?: boolean;
  /**
   * RESERVA CON VIGENCIA — «a partir de» (10-nov-2026, API 0.0.135,
   * invariante 130; ADITIVAS, solo cuando el avión tiene tarifas con
   * fecha): las horas del periodo partidas por tarifa (`usd_por_hora` = Σ
   * de los motores), las voladas ANTES de la primera tarifa (no generan
   * reserva) y el día en que esa primera empieza. Con ellas pyservices
   * redacta «Cómo se calcula» por tramo; sin ellas, el renglón de siempre.
   */
  reserva_overhaul_tramos?: Array<{
    vigente_desde: string | null;
    usd_por_hora: number;
    motores: number;
    horas_hr: number;
    usd: number;
  }>;
  reserva_overhaul_horas_sin_tarifa_hr?: number;
  reserva_overhaul_primera_vigencia?: string | null;
  /** LA RESERVA RESTA EN LA CASCADA, ANTES DEL TOTAL (9-nov-2026, API
   *  0.0.129, invariante 125; ADITIVA): `utilidad_despues_*` y
   *  `utilidad_cobrada_*` ya descontaron `reserva_overhaul_*` y los socios
   *  reciben su % de la cobrada (pyservices: fila «(−) RESERVA DE OVERHAUL»
   *  después de «(−) PERMISOS», antes de UTILIDAD DESPUÉS DE GASTOS). */
  reserva_overhaul_en_cascada?: boolean;
  /**
   * ENTREGAS A SOCIOS (21-oct-2026, invariante 100; ADITIVAS, solo con la
   * cuenta corriente disponible, justo después de la reserva): Σ de
   * `socios[].entregado_mxn` y Σ de `socios[].por_entregar_mxn` (null si
   * algún socio no tiene pesos). pyservices pinta las columnas ENTREGADO /
   * POR ENTREGAR y la fila de totales solo con ellas.
   */
  entregado_socios_mxn?: number;
  por_entregar_socios_mxn?: number | null;
  /**
   * VUELOS PAGADOS CON UTILIDADES (invariante 143; ADITIVAS, solo cuando el
   * avión tiene alguno en el periodo): `vuelos_utilidades_socios_mxn` es el
   * DISCRIMINADOR de pyservices (columna «(−) VUELOS PAGADOS CON UTILIDADES»
   * y ENTREGADO = solo dinero); `vuelos_utilidades` es el detalle por vuelo.
   */
  vuelos_utilidades_socios_mxn?: number;
  entregado_efectivo_socios_mxn?: number;
  vuelos_utilidades?: BalanceVueloUtilidadesPayload[];
  comisiones_mxn?: number;
  utilidad_antes_comisiones_mxn?: number;
}

/** Fila del RESUMEN del balance general (= totales del libro de un avión). */
export interface BalanceGeneralResumenFilaPayload {
  matricula: string;
  /** Color del avión (aeronave.color_calendario) — leyenda del libro. */
  color: string | null;
  vuelos: number;
  horas: number | null;
  horas_cobradas: number | null;
  venta_mxn: number | null;
  costo_mxn: number | null;
  /** "Gasto de combustible" del mes (hoja combustible del avión). */
  combustible_mxn?: number | null;
  /** COMISIONES que absorbe el avión (6-oct-2026, API 0.0.65): los
   *  `totales.comisiones_mxn` del libro (banco, parte del avión en la
   *  vigencia + los pagos «Comisión del vendedor (avión)» desde el 0.0.74,
   *  invariante 61, en cualquier fecha); sin ellas, el
   *  `comision_vendedor_mxn` de siempre (0, regla A). */
  comisiones_mxn?: number | null;
  /** VENTA − COSTO − COMBUSTIBLE − COMISIONES = GANANCIA (desde el API
   *  0.0.65 la ganancia de cada libro ya viene después de comisiones; con
   *  comisiones en 0 es la leyenda de siempre). */
  ganancia_mxn: number | null;
  cobrado_mxn: number | null;
  por_cobrar_mxn: number | null;
  pendientes: number;
}

/**
 * Fila del bloque POR ÍTEM de la hoja "inventario" del Balance GENERAL
 * (tiendita, 30-ago-2026). EXISTENCIA y VALOR A COSTO son A HOY (todo el
 * cardex; desde el API 0.0.36 existencia × último precio de compra al T.C.
 * oficial de hoy), no una foto al corte del periodo; el resto es del periodo.
 * null = celda vacía (sin actividad de ese tipo), nunca un 0 falso.
 */
export interface BalanceInventarioItemFilaPayload {
  /** Nombre del ítem (+ ' · nº de parte' cuando lo tiene). */
  nombre: string;
  existencia: number | null;
  /**
   * Valor a costo de la existencia en PESOS REALES (compras en MXN, o en USD
   * con TC). Ya NO incluye las capas compradas en dólares SIN tipo de cambio
   * —esas van en `valor_costo_usd`—: sumarlas aquí rotulaba dólares como
   * pesos (invariante 8, 22-sep-2026). 0 = la existencia no vale nada en
   * pesos, no «se desconoce».
   */
  valor_costo_mxn: number | null;
  /**
   * ADITIVO (22-sep-2026): valor a costo de las capas compradas en USD SIN
   * tipo de cambio, EN DÓLARES. `null` = no hay (o vale 0). Jamás se suma
   * con `valor_costo_mxn`: son dos monedas y el Excel las pinta en columnas
   * distintas, con su propio total.
   */
  valor_costo_usd: number | null;
  /**
   * ADITIVO: el valor de este producto tiene una parte en dólares sin TC
   * (`valor_costo_usd`) que NO entra al total en pesos.
   */
  sin_tc: boolean;
  /**
   * ADITIVOS (13-oct-2026, API 0.0.74): COSTO UNITARIO = último precio de
   * compra del ítem. `costo_unitario_mxn` en PESOS redondeado a centavos
   * (= `statsDe.costo_vigente_mxn`, el mismo número que la ficha del panel):
   * compra en MXN tal cual o USD × T.C. oficial de hoy (`tc_hoy` de la hoja);
   * null sin compra con costo o si el último precio es USD sin T.C.
   * `costo_unitario_usd` SOLO en ese último caso, en DÓLARES sin convertir
   * (coincide con `sin_tc` en las filas con existencia). Nunca los dos.
   * pyservices pinta la(s) columna(s) solo si alguna fila trae valor:
   * payload viejo ⇒ hoja idéntica; un pyservices viejo los ignora.
   */
  costo_unitario_mxn: number | null;
  costo_unitario_usd: number | null;
  /**
   * ADITIVOS (6-nov-2026, invariante 119; rev. 2 en el API 0.0.125): PRECIO
   * VENTA UNITARIO = el precio por unidad al que se VENDIÓ en el periodo
   * (Σ venta MXN de las salidas con precio ÷ sus unidades; así PRECIO ×
   * VENDIDOS CANT cuadra con VENDIDO MXN) o, sin ventas con precio en el
   * periodo, el de la ÚLTIMA venta registrada (`precio_venta_fuente` =
   * 'ULTIMA_VENTA': pyservices lo pinta en gris cursiva). `precio_venta_mxn`
   * en PESOS a centavos (venta MXN tal cual; USD × T.C. del día de la venta);
   * `precio_venta_usd` SOLO si la venta fue USD sin T.C. Nunca los dos; null
   * si nunca se vendió con precio. pyservices pinta la(s) columna(s) solo si
   * alguna fila trae valor; un pyservices viejo las ignora.
   */
  precio_venta_mxn: number | null;
  precio_venta_usd: number | null;
  precio_venta_fuente?: 'PERIODO' | 'ULTIMA_VENTA' | null;
  /** Cantidad y costo de las ENTRADAs del periodo (compras reales; una
   *  DEVOLUCION/AJUSTE suma stock pero no es compra). */
  compradas_cant: number | null;
  compradas_costo_mxn: number | null;
  salidas_cant: number | null;
  /** Σ venta de las salidas CON precio (lo cargado a los aviones). */
  vendido_mxn: number | null;
  /** vendido − costo de esas salidas (en pesos, T.C. del día de la venta). */
  utilidad_mxn: number | null;
  /**
   * ADITIVO (25-sep-2026, tienda VuelaTour): Σ venta en DÓLARES de las
   * salidas cuya utilidad cuenta en USD (venta USD sobre costo en dólares sin
   * T.C.). null = ninguna. Jamás se suma con `vendido_mxn`.
   */
  vendido_usd: number | null;
  /** ADITIVO: utilidad en DÓLARES de esas mismas salidas. */
  utilidad_usd: number | null;
  /** ADITIVO: salidas con venta cuya utilidad no se puede expresar (0 = ninguna). */
  ventas_sin_utilidad: number;
  /** Matrículas a las que se aplicó en el periodo (únicas, ' + '). */
  matriculas: string | null;
  /**
   * ADITIVOS (0.0.36): el USD ORIGINAL de las ventas USD-sobre-USD que YA
   * cuentan en pesos (dato secundario; pyservices no los pinta).
   */
  vendido_usd_original?: number | null;
  utilidad_usd_original?: number | null;
}

/** Hoja "inventario" del Balance GENERAL (tiendita): bloque por ítem +
 *  totales; el bloque 2 (detalle de salidas) sale de `refacciones`. */
export interface BalanceHojaInventarioPayload {
  filas: BalanceInventarioItemFilaPayload[];
  total_piezas: number | null;
  /** Σ `valor_costo_mxn` — SOLO pesos reales (ver la fila). */
  total_valor_mxn: number | null;
  /** ADITIVO: Σ `valor_costo_usd` (dólares sin TC), su propio total. */
  total_valor_usd: number;
  /** ADITIVO: cuántas filas traen `sin_tc` (la nota al pie de la hoja). */
  filas_sin_tc: number;
  total_compras_mxn: number | null;
  total_vendido_mxn: number | null;
  total_utilidad_mxn: number | null;
  /**
   * ADITIVOS (25-sep-2026): totales en DÓLARES (Σ de las filas; null si
   * ninguna fila trae USD) — su propia columna, jamás sumados con los pesos.
   */
  total_vendido_usd: number | null;
  total_utilidad_usd: number | null;
  /** ADITIVO: filas con `ventas_sin_utilidad > 0` (nota roja bajo la tabla). */
  filas_utilidad_incompleta: number;
  /** ADITIVO: margen vigente de la tienda (% sobre el último precio de compra) para la nota. */
  margen_venta_pct: number | null;
  /**
   * ADITIVOS (0.0.36): T.C. oficial de HOY con que se valúa la existencia
   * (null = sin dato) y la regla de costo ('ULTIMO_PRECIO'; ausente = API
   * previo, FIFO). pyservices cambia sus notas con ellos.
   */
  tc_hoy?: {
    tc: number;
    fecha_dato: string | null;
    fuente: string | null;
  } | null;
  regla_costo?: string | null;
}

/**
 * Balance GENERAL (regla del cliente, 18-ago): UN solo juego de hojas con
 * los datos de todos los aviones JUNTOS (filas teñidas con el color de cada
 * avión). `consolidado` = el libro FLOTA; `aviones` alimenta los bloques de
 * la hoja "balance" (los socios son por avión).
 */
export type { LibroVista } from './libro-vista.types';
export type {
  BalanceCierrePayload,
  BalanceCierreResumenFilaPayload,
  BalanceCierreVueloPayload,
} from '../aircraft/cierre-balance.util';

export interface BalanceGeneralPayload {
  generado: string;
  periodo_desde: string;
  periodo_hasta: string;
  /**
   * ADITIVO (13-oct-2026, API 0.0.75, invariante 72): solo la petición del
   * LIBRO EN PANTALLA (la agrega `libroGeneral()`); el .xlsx no la lleva.
   * pyservices marca las celdas de los gastos (`vinculos`).
   */
  vinculos_gasto?: true;
  resumen: BalanceGeneralResumenFilaPayload[];
  resumen_totales: BalanceGeneralResumenFilaPayload;
  consolidado: BalanceAvionPayload;
  aviones: BalanceAvionPayload[];
  /**
   * Hoja "otros gastos" del GENERAL (29-ago-2026; renombrada el
   * 1-sep-2026 — antes "gastos VuelaTour"; solo cambió el nombre de la
   * hoja en el renderer, este campo NO): gastos de EMPRESA — sin vuelo ni
   * avión (≠PERSONAL_DUENO, ≠GAS) sin reparto + remanentes de reparto
   * manual. Egresos de VuelaTour: FUERA de toda cascada por avión; antes
   * salían como filas sueltas de "Otros movimientos". Opcional por skew.
   */
  gastos_empresa?: BalanceAvionHojaGastosPayload;
  /**
   * Hoja "inventario" (tiendita, 30-ago-2026): resumen POR ÍTEM del periodo
   * (InventoryService.resumenTiendita — misma fuente del cardex, cero cálculo
   * paralelo). Sustituye a la hoja "refacciones" SOLO en el render del
   * general (su detalle de salidas pasa a ser el bloque 2 de esta hoja); el
   * libro INDIVIDUAL conserva la suya. Opcional por skew: un py viejo lo
   * ignora y un API viejo no lo manda (pyservices pinta "refacciones").
   */
  inventario?: BalanceHojaInventarioPayload;
  /**
   * ADITIVO (6-oct-2026, API 0.0.59): bloque «VUELATOUR (empresa)» al final
   * de la hoja «balance». Sin él (API viejo) pyservices no lo pinta.
   */
  empresa?: BalanceEmpresaBloquePayload;
  /**
   * ADITIVO (6-oct-2026, API 0.0.64): qué libro pinta pyservices con ESTE
   * MISMO payload (`?modo=` de la descarga; el API lo manda SIEMPRE).
   * 'mensual' (o ausente: API viejo) = el libro de siempre, byte-idéntico;
   * 'general' = la hoja «reporte horas FLOTA» resumida a COSTO TOTAL y
   * COSTO POR HORA (sin desglose de operación/piloto/AFAC). Solo cambia la
   * PRESENTACIÓN: ningún número del payload depende de la variante.
   */
  variante: VarianteBalanceGeneral;
  /**
   * ADITIVA (18-oct-2026, API 0.0.94, invariante 92): balance EN PESOS — la
   * columna principal es la MXN y el USD queda informativo. Viaja SIEMPRE
   * desde el 0.0.94 (raíz del general y cada `aviones[i]`; el consolidado
   * NO la lleva). Sin ella (API previo) pyservices pinta lo de siempre.
   */
  balance_en_pesos?: true;
  /**
   * ADITIVA (19-oct-2026, API 0.0.98, invariante 96): los dólares del libro
   * salen GASTO POR GASTO (la misma conversión del reparto). Con ella
   * pyservices escribe como VALOR las celdas USD de filas y hojas.
   */
  usd_por_gasto?: true;
  /** CIERRE DE MES (invariante 89; ADITIVO, solo con la migración). */
  cierre?: BalanceCierrePayload;
  /** Por matrícula: cuántos vuelos pasan / vienen y sus montos MXN. */
  resumen_cierre?: {
    pasan: BalanceCierreResumenFilaPayload[];
    vienen: BalanceCierreResumenFilaPayload[];
  };
}

/**
 * Variante del libro del Balance general VuelaTour (6-oct-2026, API 0.0.64).
 * Espejo de `BalanceGeneralRequest.variante` en pyservices (default
 * 'mensual'). La lista de valores válidos vive en
 * `aircraft/balance-general-modo.util.ts` (`MODOS_BALANCE_GENERAL`).
 */
export type VarianteBalanceGeneral = 'mensual' | 'general';

/** Fila de la pestaña "Otros movimientos" (28-ago, hoja manual del cliente):
 *  egreso (lo pagado) apareado por concepto ESTRUCTURAL con el ingreso (lo
 *  cobrado al cliente) y su remanente. Lados opcionales: una fila puede ser
 *  solo-ingreso o solo-egreso. */
export interface BalanceOtroMovimientoFilaPayload {
  /**
   * «#364» en las filas de un vuelo (23-oct-2026, API 0.0.105, invariante
   * 106; fuente única `claveOtrosMovimientos`: ya no «#364 · beh05-011026» ni
   * el legado «vtbeh364»); en las sueltas, «tuas sin vuelo», «gas sin
   * avión», «otros movimientos sin vuelo» (23-oct-2026, invariante 107: un
   * gasto «Otros movimientos (VuelaTour)» sin vuelo), «ING-n»…
   */
  clave: string;
  /**
   * CLAVES SIN APODO (invariante 106; ADITIVOS, viajan SIEMPRE desde el
   * 0.0.105 en las filas de un VUELO, también en las AFAC_VUELO, que los
   * COPIAN de la fila del libro): nombre completo del cliente, consecutivo
   * del vuelo dentro de su cliente (null sin la migración) y la ruta del
   * vuelo como la arma la hoja maestra («CUN-HOL-CUN»). Las filas sueltas no
   * los llevan.
   */
  cliente?: string | null;
  consecutivo_cliente?: number | null;
  avion_color: string | null;
  /**
   * Estado del vuelo de la fila (CANCELADO se pinta en rojo). undefined en
   * las filas sueltas (sin vuelo). La pestaña lista vuelos de TODOS los
   * estados — el MISMO universo que la hoja maestra del balance.
   */
  estado?: string | null;
  fecha_vuelo: string | null;
  ruta?: string | null;
  concepto_egreso: string | null;
  egreso_mxn: number | null;
  fecha_egreso: string | null;
  concepto_ingreso: string | null;
  ingreso_mxn: number | null;
  fecha_ingreso: string | null;
  remanente_mxn: number | null;
  /** «factura vuelatour» (col J): misma etiqueta que `factura_vuelatour` de la hoja maestra (invariante 60: «Pendiente de factura» / «No lleva factura» / null = sin cobros). */
  factura: string | null;
  /**
   * Desglose línea por línea de la celda (una fila por vuelo, 28-ago):
   * pyservices lo pinta como COMENTARIO de la celda de ingreso / egreso.
   */
  nota_ingreso?: string | null;
  nota_egreso?: string | null;
  /**
   * ADITIVA (13-oct-2026, API 0.0.74, invariante 62): 'AFAC' = fila por
   * avión de PERMISOS AFAC (ingreso: provisión del periodo; egreso: los
   * permisos pagados CITADOS con $0.00 «a cargo del avión» —ya restan en la
   * cascada de su avión—), anexada al final de `filas` por `payloadGeneral`;
   * pyservices nuevo pinta un encabezado de sección antes de la primera; un
   * pyservices previo la pinta como fila normal (suma igual). Las filas por
   * vuelo y las sueltas no la traen.
   * DESDE EL 0.0.89 (16-oct-2026, invariante 90) el API manda
   * 'AFAC_VUELO' = UNA fila por VUELO con AFAC: INGRESO (G) = lo RESERVADO
   * (`permiso_afac_mxn` de la fila del libro, TAL CUAL), EGRESO (D) = el
   * COSTO REAL que VuelaTour pagó a AFAC (null = sin capturar; es la celda
   * EDITABLE del libro en pantalla), remanente = reservado − real. Al final
   * de `filas`, contiguas, con `afac` como ÚLTIMA llave. 'AFAC' ya no se
   * genera (pyservices la conserva por skew con un API 0.0.74–0.0.88).
   */
  seccion?: 'AFAC' | 'AFAC_VUELO';
  /**
   * ADITIVA (16-oct-2026, API 0.0.89, invariante 90), ÚLTIMA llave, SOLO en
   * las filas `seccion: 'AFAC_VUELO'`: los datos del vuelo para pintar la
   * fila y para la celda EDITABLE del costo real (columna D, EGRESO).
   */
  afac?: BalanceAfacVueloPayload;
}

/**
 * Datos de una fila «AFAC por vuelo» (16-oct-2026, API 0.0.89, invariante
 * 90). Los números son los de la fila del libro TAL CUAL (nadie recalcula):
 * `reservado_mxn` = `permiso_afac_mxn` = round2(tarifa × tc_costos ×
 * horas_cobradas). `editable` lo decide el API SIN conocer al usuario
 * (migración aplicada, fila dueña, avión de la flota y mes contable
 * ABIERTO); el ROL lo decide el panel (`ROLES_AFAC_REAL`) y el PUT lo vuelve
 * a validar.
 */
export interface BalanceAfacVueloPayload {
  vuelo_id: string;
  matricula: string;
  /** Horas cobradas de la parte de ESTE avión (exactas, sin redondear). */
  horas_cobradas: number | null;
  tarifa_usd_hr: number | null;
  /** T.C. de costos (z) del vuelo, TAL CUAL multiplicó. */
  tc_costos: number | null;
  reservado_mxn: number | null;
  /** null = sin capturar (o fila NO dueña de un vuelo multi-avión). */
  costo_real_mxn: number | null;
  remanente_mxn: number | null;
  capturado_por_nombre: string | null;
  /** ISO del momento en que se capturó el valor VIGENTE. */
  capturado_at: string | null;
  notas: string | null;
  /** Mes CONTABLE 'YYYY-MM' del vuelo (invariante 89). */
  mes_contable: string | null;
  editable: boolean;
  /** Por qué no se puede editar (es-MX), o null si es editable. */
  motivo_no_editable: string | null;
  /** «Viene de septiembre 2026» / «Pendiente de cobro: pasará a …». */
  cierre_marca: string | null;
}

/**
 * Un gasto marcado «Pago de AFAC» del periodo (16-oct-2026, invariante 90):
 * NO resta en ningún avión ni egresa en VuelaTour (el egreso es el costo
 * real por vuelo); va en el resumen para la comparación del mes. Cada pago
 * cae en el libro/mes en que vivía sin la marca (marcar no lo mueve).
 */
export interface BalanceAfacPagoPayload {
  gasto_id: string | null;
  fecha: string | null;
  /** Detalle del libro + « · XA-VGV» (con avión) — « · vuelo #280» ya viene en el detalle. */
  detalle: string;
  matricula: string | null;
  /** null = USD sin T.C. (no suma: `pagos_sin_tc`). */
  monto_mxn: number | null;
  moneda_original: string | null;
  monto_original: number | null;
}

/**
 * Resumen «AFAC DEL PERIODO» de «otros movimientos» (16-oct-2026, API
 * 0.0.89, invariante 90): para el bloque bajo TOTALES (FUERA de las sumas)
 * y los avisos. Viaja con ≥ 1 fila AFAC_VUELO, con pagos marcados o con
 * reales fuera de libro.
 */
export interface BalanceAfacResumenPayload {
  /** Vuelos distintos con fila AFAC_VUELO. */
  vuelos: number;
  vuelos_con_reservado: number;
  vuelos_con_real: number;
  /** Con reservado > 0 y sin real (solo con la migración). */
  vuelos_sin_real: number;
  /** Σ reservado de las filas (round2). */
  reservado_mxn: number;
  /** Σ costo real capturado (una vez por vuelo). */
  costo_real_mxn: number;
  /** round2(reservado − real). */
  remanente_mxn: number;
  /** Σ pagos marcados con pesos. */
  pagado_mxn: number;
  /** Pagos marcados en USD sin T.C. (no suman). */
  pagos_sin_tc: number;
  /** round2(pagado − costo real). */
  diferencia_pagado_mxn: number;
  /** Red de seguridad: reales de vuelos sin fila en ningún libro (esperado 0). */
  reales_fuera_de_libro_mxn: number;
  /** Por `fecha`. */
  pagos: BalanceAfacPagoPayload[];
}

export interface BalanceHojaOtrosMovimientosPayload {
  /** Filas ligadas a vuelos (agrupadas por clave). */
  filas: BalanceOtroMovimientoFilaPayload[];
  /** Movimientos SIN avión y SIN vuelo (gastos de empresa hoy invisibles). */
  filas_sueltas: BalanceOtroMovimientoFilaPayload[];
  /**
   * ADITIVA (28-sep-2026, invariante 31): `true` SOLO si algún vuelo del
   * periodo tiene gasto real `COMISION_VENDEDOR` (desde el 0.0.74 no hay
   * provisión que reemplazar: invariante 61). Sin pagos reales la clave NO
   * viaja; pyservices cambia sus leyendas solo con ella.
   */
  hay_pago_vendedor_real?: true;
  /**
   * ADITIVA (12-oct-2026, API 0.0.73, invariante 58): `true` = este libro
   * ya NO provisiona el pago al vendedor en esta pestaña. Sin gasto real
   * `COMISION_VENDEDOR` ligado al vuelo, la fila del vuelo no lleva egreso
   * del vendedor (ni concepto, ni monto, ni fecha, ni la marca del
   * amarillo); el ingreso cobrado al cliente se queda y el remanente es el
   * ingreso. Con gasto real, el apareo de siempre. Desde el 0.0.73 viaja
   * SIEMPRE; pyservices activa con ella sus leyendas nuevas (un API previo
   * no la manda ⇒ las leyendas de hoy, byte a byte).
   */
  sin_provision_vendedor?: true;
  /**
   * ADITIVA (13-oct-2026, API 0.0.74, invariante 61): «0.0.74: comisión del
   * vendedor solo como gasto real, en dos categorías». La «Comisión del
   * vendedor (VuelaTour)» egresa aquí; la «Comisión del vendedor (avión)»
   * que carga un avión (vuelo COMPLETADO o CANCELADO con cobros retenidos)
   * resta en su columna COMISIONES y esta pestaña la muestra con egreso
   * $0.00 «· a cargo del avión …» (si ningún avión la carga, la paga
   * VuelaTour y el concepto dice por qué). Viaja SIEMPRE desde el 0.0.74
   * (pyservices cambia solo leyendas; manda sobre `sin_provision_vendedor`).
   */
  comision_vendedor_solo_gasto_real?: true;
  /**
   * ADITIVA (13-oct-2026, API 0.0.75, invariante 67): los ingresos de
   * resultado ASIGNADOS a un avión ya NO están en `filas_sueltas` (cuentan
   * en la hoja «Otros ingresos» de su libro, en su cascada y en su reparto;
   * el bloque VUELATOUR los excluye por construcción). Viaja SIEMPRE desde
   * el 0.0.75, después de `comision_vendedor_solo_gasto_real` y antes de
   * `afac_en_filas`; pyservices cambia con ella solo la fila 2.
   */
  otros_ingresos_por_avion?: true;
  /**
   * ADITIVA (13-oct-2026, API 0.0.74, invariante 62): viaja SOLO cuando
   * `filas` termina con ≥1 fila `seccion: 'AFAC'` (sin provisión ni
   * permisos pagados la llave NO existe ⇒ la pestaña sale byte a byte como
   * sin esta decisión: ni filas AFAC ni bandera). Se asigna después de
   * construir el objeto: es la ÚLTIMA llave (goldens con JSON.stringify). Con ella pyservices retira el bloque informativo
   * `afac` del 0.0.69–0.0.73 (que este API ya no manda —invariante 53 (2)
   * SUPERSEDIDA—; pyservices conserva su modelo por skew) y activa
   * encabezado, fila 2 y textos del bloque VUELATOUR.
   * DESDE EL 0.0.89 (invariante 90) el API YA NO la manda: manda
   * `afac_por_vuelo` (nunca las dos desde el mismo API).
   */
  afac_en_filas?: true;
  /**
   * ADITIVA (16-oct-2026, API 0.0.89, invariante 90), penúltima llave: viaja
   * SOLO cuando `filas` termina con ≥ 1 fila `seccion: 'AFAC_VUELO'`. Con
   * ella pyservices pinta esas filas en las columnas de siempre (D = costo
   * real editable, G = reservado), la leyenda de la fila 2, el bloque «AFAC
   * DEL PERIODO» y las etiquetas del bloque VUELATOUR.
   */
  afac_por_vuelo?: true;
  /**
   * ADITIVA (16-oct-2026, API 0.0.89, invariante 90), ÚLTIMA llave: resumen
   * del periodo (con filas AFAC_VUELO, pagos marcados o reales fuera de
   * libro). Informativo: NO entra a TOTALES ni al bloque VUELATOUR.
   */
  afac_resumen?: BalanceAfacResumenPayload;
}

export interface BalanceAvionPayload {
  generado: string;
  matricula: string;
  modelo: string | null;
  /**
   * ADITIVO (13-oct-2026, API 0.0.75, invariante 72): solo la petición del
   * LIBRO EN PANTALLA (la agrega `libro()`); el .xlsx no la lleva.
   */
  vinculos_gasto?: true;
  /** Color del avión (aeronave.color_calendario) — bloques del general. */
  avion_color?: string | null;
  periodo_desde: string;
  periodo_hasta: string;
  permiso_afac_usd_hr: number | null;
  tc_promedio: number | null;
  horas_voladas_hr: number;
  vuelos: BalanceAvionVueloPayload[];
  totales: BalanceAvionTotalesPayload;
  /** Gastos con avión y SIN vuelo (salvo GAS → combustible, PERMISO →
   *  permisos y salidas de inventario → refacciones) + parciales de reparto
   *  manual de categoría INDIRECTO/NOMINA. Desde el 2-sep-2026 el libro
   *  INDIVIDUAL pinta esta lista Y `otros_gastos` JUNTAS en una sola
   *  pestaña "Gastos Indirectos" (fusión de presentación en pyservices; el
   *  contrato no cambió). */
  gastos_indirectos: BalanceAvionHojaGastosPayload;
  /** Hoja "refacciones" (29-ago-2026): salidas de inventario (gasto
   *  REFACCION medio BODEGA ligado al cardex), separadas de "Gastos
   *  Indirectos". Opcional por skew de deploy. */
  refacciones?: BalanceAvionHojaGastosPayload;
  /** Parte de este avión de los gastos administrativos de la empresa
   *  repartidos a mano (filas "reparto manual: $X de $Y"). Sigue viajando
   *  APARTE porque alimenta la hoja "repartidos a aviones" del Balance
   *  general VuelaTour; en el individual se pinta dentro de "Gastos
   *  Indirectos". La cascada resta cada lista UNA vez. */
  otros_gastos: BalanceAvionHojaGastosPayload;
  permisos: BalanceAvionHojaGastosPayload;
  /** Hoja mensual de combustible (26-ago-2026). Opcional por skew de deploy. */
  combustible?: BalanceAvionHojaCombustiblePayload;
  balance: BalanceAvionBalancePayload;
  /** Pestaña "Otros movimientos" (28-ago): solo la manda el GENERAL. */
  otros_movimientos?: BalanceHojaOtrosMovimientosPayload;
  pendientes: string[];
  /**
   * ADITIVA (12-oct-2026, API 0.0.73, invariante 58), la misma llave que
   * `otros_movimientos.sin_provision_vendedor`, al nivel raíz: el libro
   * INDIVIDUAL no trae esa pestaña y la nota del pago al vendedor de su hoja
   * de vuelos cambia solo con esta bandera (pyservices). `buildPayload` la
   * manda SIEMPRE desde el 0.0.73 (libros individuales y los `aviones[]`
   * del general); el consolidado «FLOTA» del general no la lleva (su nota
   * no habla del pago al vendedor). Un API previo no la manda.
   */
  sin_provision_vendedor?: true;
  /**
   * ADITIVA (13-oct-2026, API 0.0.74, invariante 60): la columna FACTURA
   * VUELATOUR dice «Pendiente de factura» / «No lleva factura» / vacío = sin
   * cobros según los cobros y la solicitud del vuelo. Viaja SIEMPRE en el
   * libro individual, en cada `aviones[]` del general Y en el consolidado
   * FLOTA (los dos usan `_hoja_maestra`); pyservices cambia SOLO la nota al
   * pie de la hoja maestra. Un API previo no la manda ⇒ nota de hoy.
   */
  factura_vuelatour_segun_cobros?: true;
  /**
   * ADITIVA (14-oct-2026, API 0.0.77, invariante 60), justo después de
   * `factura_vuelatour_segun_cobros`: decisión del cliente «un anticipo
   * devuelto no lleva factura» — «No lleva factura» también cuando el dinero
   * del vuelo se devolvió completo. Viaja SIEMPRE en el libro individual, en
   * cada `aviones[]` del general Y en el consolidado FLOTA; pyservices
   * cambia SOLO la nota al pie de la hoja maestra
   * (`_NOTA_FACTURA_VUELATOUR_DEVOLUCION`). Un API previo no la manda ⇒ las
   * dos notas de siempre.
   */
  factura_vuelatour_devolucion?: true;
  /**
   * ADITIVA (18-oct-2026, API 0.0.94, invariante 92): balance EN PESOS. Viaja
   * en el libro individual y en cada `aviones[]` del general (NO en el
   * consolidado FLOTA, cuyo bloque `balance` no se pinta). pyservices pinta
   * la cascada, los socios y el bloque VUELATOUR con la MXN como principal.
   */
  balance_en_pesos?: true;
  /**
   * ADITIVA (19-oct-2026, API 0.0.98, invariante 96): dólares GASTO POR
   * GASTO (la misma conversión del reparto). Viaja SIEMPRE.
   */
  usd_por_gasto?: true;
  /**
   * ADITIVA (13-oct-2026, API 0.0.74, invariante 61): «0.0.74: comisión del
   * vendedor solo como gasto real, en dos categorías» (COMISIONES = parte
   * del avión de la comisión bancaria + los pagos «Comisión del vendedor
   * (avión)» capturados; sin pago, solo la bancaria; la «(VuelaTour)» nunca).
   * Viaja SIEMPRE en el libro individual, en cada `aviones[]`
   * del general Y en el consolidado FLOTA (a diferencia de
   * `sin_provision_vendedor`; como `factura_vuelatour_segun_cobros`: las
   * notas de la hoja de vuelos del general salen del consolidado).
   * pyservices cambia con ella solo textos. Un API previo no la manda.
   */
  comision_vendedor_solo_gasto_real?: true;
  /**
   * ADITIVA (13-oct-2026, API 0.0.75, invariante 67): hoja «Otros ingresos»
   * del avión (ingresos de resultado registrados en Ingresos con ESTE avión,
   * en el mes de su `fecha`). SIEMPRE en los libros de avión (individual y
   * cada `aviones[]` del general; vacía = `{filas: [], total_mxn: 0, usd:
   * 0}`), también en EXTERNOS (vacía); en el consolidado FLOTA SOLO si algún
   * libro trae filas (hoja «otros ingresos aviones»). ÚLTIMA llave del
   * libro. Su presencia manda en pyservices (pestaña y línea de la cascada).
   */
  otros_ingresos_avion?: BalanceAvionHojaOtrosIngresosPayload;
  /**
   * CIERRE DE MES (16-oct-2026, API 0.0.88, invariante 89; ADITIVO, solo
   * con la migración): estado del mes y las listas `pasan` / `vienen` /
   * `pasarian` (`BalanceCierre` de pyservices).
   */
  cierre?: BalanceCierrePayload;
  /**
   * ADITIVA (16-oct-2026, API 0.0.89, invariante 90), ÚLTIMA llave del
   * libro, SOLO con ≥ 1 gasto marcado «Pago de AFAC»: esos PERMISO salen de
   * la hoja «permisos» (no restan al avión: los paga VuelaTour) y viajan
   * aquí con la MISMA conversión (`tc_por_fila`). El general los junta en
   * `otros_movimientos.afac_resumen.pagos`. Sin marcados la llave no viaja.
   */
  pagos_afac?: BalanceAvionHojaGastosPayload;
}

export interface GastoVueloSugerenciaPayload {
  gasto: {
    fecha: string | null;
    monto: number | null;
    moneda: string | null;
    categoria: string | null;
    notas: string | null;
    lugar: string | null;
    piloto_nombre: string | null;
  };
  candidatos: Array<{
    vuelo_id: string;
    folio: number | null;
    fecha_vuelo: string | null;
    matricula: string | null;
    ruta: string | null;
    /** CANCELADO = ya no vuela (la IA lo elige solo con evidencia clara). */
    estado: string | null;
  }>;
}

export interface GastoVueloSugerenciaResult {
  vuelo_id_sugerido: string | null;
  confianza: number;
  razon: string;
  modelo: string;
  /** Consumo de tokens (aditivo; None en el early-return sin candidatos). */
  uso_ia?: UsoIaPayload | null;
}

export interface ArchivoZipPayload {
  nombre: string;
  contenido_b64: string;
}
export interface ZipPayload {
  archivos: ArchivoZipPayload[];
}

// ===== Carga masiva de combustibles (plantilla Excel + parseo del archivo) =====

export interface PlantillaCombustiblePayload {
  matriculas: string[];
  proveedores: string[];
  medios_pago: string[];
  monedas: string[];
  tipos_combustible: string[];
}

/**
 * Fila CRUDA leída del Excel por pyservices (sin validación de negocio:
 * cualquier campo puede venir null o con basura — el API valida todo).
 */
export interface FilaCombustibleCruda {
  fila: number;
  matricula: string | null;
  /** 'YYYY-MM-DD' */
  fecha: string | null;
  /** 'HH:MM' o null */
  hora: string | null;
  litros: number | null;
  monto: number | null;
  moneda: string | null;
  tipo_cambio: number | null;
  tipo_combustible: string | null;
  lugar: string | null;
  proveedor: string | null;
  medio_pago: string | null;
  folio_vuelo: string | number | null;
  comprobante: string | null;
  notas: string | null;
}

export interface ParseCombustibleResult {
  filas: FilaCombustibleCruda[];
}

// ===== Alta masiva de inventario (plantilla Excel + parseo del archivo) =====

export interface PlantillaInventarioPayload {
  /** Categorías ya usadas en bodega (lista desplegable). */
  categorias: string[];
  /** Unidades de medida sugeridas (pieza, botella, litro…). */
  unidades: string[];
  monedas: string[];
}

/**
 * Fila CRUDA del Excel de inventario leída por pyservices (sin validación de
 * negocio: el API valida todo en inventory/inventario-masivo). Claves
 * snake_case de las columnas de la plantilla: nombre, marca, categoria,
 * numero_parte, codigo, unidad, descripcion, ubicacion, stock_minimo,
 * existencia_inicial, costo_unitario, moneda, tipo_cambio, empaque_nombre,
 * empaque_factor, empaque_codigo, notas — el API tolera alias.
 */
export interface FilaInventarioCruda {
  fila: number;
  [columna: string]: string | number | boolean | null | undefined;
}

export interface ParseInventarioResult {
  filas: FilaInventarioCruda[];
}

/**
 * PDF de COTIZACIÓN DE GRUPO (4-sep-2026) → pyservices
 * `POST /reportes/cotizacion-grupo`. Contrato ADITIVO y skew-tolerante:
 * todo lo que no exista en la plantilla se ignora. El dinero viene YA
 * consolidado desde el API (Σ de los desgloses canónicos de los hijos
 * vivos; comisión del vendedor y redondeo hacia arriba ABSORBIDOS en
 * `servicio_aereo_usd`, igual que el PDF de cotización de un avión);
 * pyservices solo pinta.
 */
export interface CotizacionGrupoPdfAvion {
  posicion: number;
  modelo: string | null;
  /** Matrícula real; la plantilla aplica su regla vigente de mostrarla o no. */
  matricula: string | null;
  asientos: number | null;
  pasajeros: number;
  rotaciones: number;
  tiempo_hr: number | null;
  /** ISO de la salida planeada (tramo 1 del hijo) o null. */
  salida_estimada: string | null;
  /** Total del hijo (USD); pintar SOLO con `mostrar_subtotal_por_avion`. */
  subtotal_usd: number | null;
  /** Tarifa/hr del hijo; pintar SOLO con `mostrar_tarifa`. */
  tarifa_hora_usd: number | null;
  velocidad_kts: number | null;
  num_motores: number | null;
  motor_hp: number | null;
  caracteristicas: string[];
  /** data URI base64 (mismo mecanismo que /reportes/cotizacion) o null. Solo el primer avión de cada modelo las trae. */
  foto_exterior: string | null;
  foto_interior: string | null;
  foto_exterior_url: string | null;
  foto_interior_url: string | null;
}

export interface CotizacionGrupoPdfRequest {
  /** "G-12" */
  folio_grupo: string;
  folio: number;
  nombre: string;
  cliente: string;
  /** ISO de la salida del grupo. */
  fecha: string | null;
  pasajeros_total: number;
  aviones_total: number;
  /** "CUN → CZA → CUN" (solo tramos visibles de la plantilla). */
  ruta: string | null;
  itinerario: Array<{
    orden: number;
    origen: string;
    destino: string;
    es_ferry: boolean;
    requiere_pernocta: boolean;
    tipo_parada: string;
    servicio_notas: string | null;
    /** 'YYYY-MM-DD' de pared o null. */
    fecha: string | null;
  }>;
  mapa_puntos: Array<{
    orden: number;
    origen_iata: string;
    destino_iata: string;
    o_lat: number;
    o_lon: number;
    d_lat: number;
    d_lon: number;
    es_ferry: boolean;
  }>;
  /** Líneas consolidadas ya "aptas para el cliente" (sin comisión del vendedor ni redondeo como línea). */
  desglose_consolidado: Array<{
    clave: string;
    concepto: string;
    monto_usd: number;
    cantidad?: number;
    unitario?: number;
    moneda?: string;
  }>;
  servicio_aereo_usd: number;
  horas_total_hr: number;
  tuas_usd: number;
  tuas_detalle: string[];
  extras: Array<{
    concepto: string;
    monto_usd: number;
    cantidad?: number;
    unitario?: number;
    moneda: string;
    aplica_iva: boolean;
  }>;
  extras_total_usd: number;
  viaticos_pernocta_usd: number;
  descuento_usd: number;
  subtotal_usd: number;
  iva_pct: number;
  iva_usd: number;
  total_usd: number;
  total_mxn: number | null;
  tc_usd_mxn: number | null;
  precio_por_persona_usd: number | null;
  moneda: 'USD';
  mostrar_precio_por_persona: boolean;
  mostrar_tarifa: boolean;
  mostrar_anexo_aviones: boolean;
  mostrar_subtotal_por_avion: boolean;
  mostrar_itinerario: boolean;
  aviones: CotizacionGrupoPdfAvion[];
  notas: string | null;
  condiciones: string | null;
}

// ===== PDF «Cotización interna» v2 (8-sep-2026) — UNA hoja para la oficina =====
// NUNCA se manda al cliente. Feedback de administración (8-sep, con su formato
// de siempre): SOLO lo de la COTIZACIÓN — fecha protagonista = día del vuelo,
// tabla de tramos desglosados (RUTA con nombre de ciudad · FECHA · MILLAS ·
// TIEMPO DE VUELO con calzos · COSTO POR HORA · TOTAL POR TRAMO), desglose
// canónico, TUAS solo las COBRADAS, cobros compactos, notas internas. Nada
// de operación (tacos, horas voladas, avión operativo, piloto del tramo,
// traslados) ni partición/gastos/utilidad/CFDI: eso vive en el reporte del
// vuelo. Todo lo que viaja ya está calculado por las fuentes únicas del API
// (desglose canónico v1.3 del snapshot, cobrosEnUsd, pagoVendedorUsd);
// pyservices SOLO pinta. Nombres exactos del pydantic
// `CotizacionInternaPdfRequest` (aditivo, extra="ignore").

/**
 * Tramo COTIZADO (`snapshot.tramos[]`, ruta comercial congelada — ocultos
 * incluidos, sin tramos operativos ni cancelaciones): una fila de la tabla
 * de administración. `tiempo_hr` es el tiempo COBRABLE del tramo e INCLUYE
 * el calzo (0.15 h por aterrizaje) tal cual lo congeló el motor.
 */
export interface CotizacionInternaTramoCotizadoPdf {
  /** Numeración 1..N. */
  orden: number;
  /** "Cancun-Merida": ciudad del catálogo de aeropuertos (fallback nombre, fallback IATA). */
  ruta: string;
  origen_iata: string;
  destino_iata: string;
  origen_nombre: string;
  destino_nombre: string;
  /** Día del tramo YYYY-MM-DD (pared Cancún): `escala.fecha_salida_plan` → `escala.pdf_fecha` → fecha del tramo anterior → `vuelo.fecha_vuelo`. */
  fecha: string | null;
  /** Millas náuticas del tramo (`snapshot.tramos[].millas`). */
  millas: number | null;
  /** Horas cobrables del tramo CON calzos (decimal, 4 dec.). */
  tiempo_hr: number;
  /** LEGADO (compatibilidad): mismo tiempo como "hh:mm" (1.3 → "01:18"). Ya no se pinta desde el API 0.0.33. */
  tiempo_hhmm: string;
  /**
   * Lo que PINTA la columna «TIEMPO VUELO (HRS)» (API 0.0.33): horas
   * decimales con 2 decimales fijos («1.19»), repartidas por residuo mayor
   * para que Σ tramos == `tramos_tiempo_total_horas`
   * (`repartirHorasDecimales`). `null` = el tramo no trae tiempo («—»).
   */
  tiempo_horas: string | null;
  /** Tarifa USD/hr aplicada al tramo: la del snapshot por tramo si algún día viaja, si no la ÚNICA del vuelo (`snapshot.tarifa.usd_por_hora`). */
  tarifa_hora_usd: number | null;
  /** Costo del tramo: `snapshot.tramos[].total_usd` si existe; si no `round2(tiempo_hr × tarifa)` (único cálculo nuevo, en el API). */
  total_usd: number;
  /** Pax del tramo (0 en ferry). */
  pax: number | null;
  es_ferry: boolean;
  /** `requiere_pernocta` del tramo. */
  pernocta: boolean;
  pernocta_usd: number;
  /** TUAS prorrateados al tramo por el motor (informativo; la línea canónica es por aeropuerto). */
  tuas_usd: number;
  /** true = fila ÚNICA de respaldo (snapshot anterior al desglose por tramo o cotización sin snapshot). */
  consolidado: boolean;
}

/** TUA COBRADA (`snapshot.tuas.filas`: el motor ya excluye las exentas / $0). */
export interface CotizacionInternaTuaCobradaPdf {
  iata: string;
  pax: number;
  /** Monto por pax en moneda NATIVA. */
  unitario: number;
  /** 'USD' | 'MXN'. */
  moneda: string;
  /** pax × unitario en moneda nativa. */
  total_nativo: number;
  /** TC congelado con el que se convirtió (null en USD). */
  tc_aplicado: number | null;
  /** Igual a la línea TUAS del desglose canónico. */
  total_usd: number;
}

/**
 * Línea del desglose canónico v1.3 (`snapshot.desglose`, orden canónico,
 * Σ monto_usd == total_usd exacto) ENRIQUECIDA con la operación que la
 * produjo. Claves: TIEMPO_VUELO, TUAS, EXTRA, COMISION_VENDEDOR, AJUSTE,
 * IVA, PERNOCTA. Solo líneas reales: los TUAS exentos NO viajan.
 */
export interface CotizacionInternaLineaPdf {
  clave: string;
  concepto: string;
  monto_usd: number;
  /** TIEMPO_VUELO: horas cobrables · TUAS: pax · EXTRA: cantidad · COMISION POR_HORA: horas. */
  cantidad?: number;
  /** TIEMPO_VUELO: tarifa/hr · TUAS: monto por pax NATIVO · EXTRA: unitario · COMISION POR_HORA: tarifa/hr. */
  unitario?: number;
  /** Moneda NATIVA del unitario/monto_nativo ('USD' | 'MXN'). */
  moneda?: string;
  /** Total en moneda nativa (TUAS/extras en MXN). */
  monto_nativo?: number;
  /** TC congelado con el que se convirtió una línea MXN. */
  tc_aplicado?: number | null;
  /** EXTRA: grava IVA o no. */
  aplica_iva?: boolean;
}

/** Un cobro de `cobro_vuelo` (parte de sobre incluida) con su liga bancaria. */
export interface CotizacionInternaCobroPdf {
  /** `cobro_vuelo.fecha_cobro` ISO. */
  fecha: string | null;
  /** `metodo_cobro` crudo (BILLPOCKET, HSBC_LINK, TRANSFERENCIA, CHEQUE, EFECTIVO, DOLARES, OTRO, PAYWISE). */
  metodo: string;
  /** Etiqueta es-MX del método. */
  metodo_label: string;
  /** BRUTO que pagó el cliente (negativo = reembolso). */
  monto: number;
  moneda: string;
  /** `cobro_vuelo.tc_usd_mxn` (null en USD o sin captura). */
  tc: number | null;
  /** Equivalente USD por `cobrosEnUsd` (TC del cobro o del vuelo); null si MXN sin ningún TC. */
  monto_usd: number | null;
  comision_pct: number | null;
  /** Comisión del banco en la moneda del cobro. */
  comision_monto: number | null;
  /** `monto − comision_monto` (= monto sin comisión). Regla comision-bancaria.util. */
  neto: number;
  referencia: string | null;
  cuenta_destino: string | null;
  notas: string | null;
  /** Fuente única cobro-conciliado.util (liga directa o del sobre). */
  conciliado: boolean;
  es_reembolso: boolean;
  /** Parte de un SOBRE de grupo: folio "G-12" | null. */
  sobre_grupo_folio: string | null;
  sobre_grupo_monto_total: number | null;
  sobre_grupo_moneda: string | null;
  grupo_factor: number | null;
  registrado_por: string | null;
}

export interface CotizacionInternaPdfRequest {
  // ---- (1) Cabecera ----
  folio: string;
  version: number | null;
  /** Estado crudo (RESERVA…CANCELADO) y su etiqueta es-MX. */
  estado: string;
  estado_label: string;
  tipo: string | null;
  cliente: string;
  razon_social: string | null;
  cliente_rfc: string | null;
  es_broker: boolean;
  /** FECHA PROTAGONISTA: día del vuelo YYYY-MM-DD (pared Cancún de `vuelo.fecha_vuelo`). */
  fecha_vuelo: string | null;
  /** Último día del viaje YYYY-MM-DD (`vuelo.fecha_fin`) SOLO si es multi-día y difiere; null si no. */
  fecha_vuelo_fin: string | null;
  /** Fecha de cotización (`fecha_solicitud`, fallback `created_at`), ISO — se pinta en pequeño. */
  fecha: string | null;
  fecha_confirmacion: string | null;
  /** 'PUBLICO' | 'BROKER' | null y su etiqueta. */
  tarifa_tipo: string | null;
  tarifa_tipo_label: string | null;
  tarifa_hora_usd: number | null;
  tarifa_override: boolean;
  tarifa_preferencial: boolean;
  /** `vuelo.metodo_cobro` crudo (+ detalle si OTRO) y etiqueta. */
  metodo_cobro: string | null;
  metodo_cobro_detalle: string | null;
  metodo_cobro_label: string | null;
  tc_usd_mxn: number | null;
  /** Vendedor con comisión (`comision_vendedor_nombre`). */
  vendedor: string | null;
  /** Usuario que creó la cotización (`vuelo.created_by` → nombre). */
  cotizado_por: string | null;
  /** Avión COTIZADO (snapshot); sin snapshot cae al avión del vuelo. Matrícula SIEMPRE visible aquí. */
  aeronave_cotizada_modelo: string | null;
  aeronave_cotizada_matricula: string | null;
  /**
   * Avión UTILIZADO: el asignado HOY al vuelo/tramos (11-sep-2026, control
   * interno). Se cotiza con un avión y a veces vuela otro — el PDF del
   * CLIENTE sigue mostrando solo el modelo COTIZADO; el interno pinta los
   * dos. null en externos (su ficha ajena va en `avion_externo`) y sin
   * avión asignado. pyservices arma el texto «matrícula · modelo».
   */
  aeronave_utilizada: {
    matricula: string | null;
    modelo: string | null;
  } | null;
  /** ⚠ el avión cotizado y el utilizado NO son el mismo (comparado por id). */
  aeronave_cotizada_vs_utilizada_difiere: boolean;
  /** Vuelo cubierto por externo: "Modelo · Matrícula" (+ operador). */
  avion_externo: string | null;
  operador_externo: string | null;
  piloto: string | null;
  copiloto: string | null;
  /** Apoyos de nivel vuelo (nombres). */
  apoyos: string[];
  pasajeros: number;
  /** "CUN → HOL → CUN" de los tramos COTIZADOS (puntosRutaVisible; ocultos incluidos). */
  ruta: string | null;
  itinerario_operativo: boolean;
  cotizacion_abierta: boolean;
  es_interno: boolean;
  es_externo: boolean;
  /** Vuelo hijo de una cotización de GRUPO. */
  grupo_folio: string | null;
  grupo_posicion: number | null;
  grupo_total_aviones: number | null;
  combinado_con_folio: string | null;

  // ---- (2) Tramos cotizados y horas ----
  tramos_cotizados: CotizacionInternaTramoCotizadoPdf[];
  /** Σ `tiempo_hr` de la tabla (4 dec.) y su "hh:mm" (LEGADO, ya no se pinta). */
  tramos_tiempo_total_hr: number;
  tramos_tiempo_total_hhmm: string;
  /** Fila TOTAL de «TIEMPO VUELO (HRS)» (API 0.0.33): «2.38» = Σ `tiempo_horas`. */
  tramos_tiempo_total_horas: string;
  /** Σ `total_usd` de la tabla (fila TOTAL). */
  tramos_total_usd: number;
  /** Línea TIEMPO_VUELO canónica − Σ tramos (0 si cuadra). Σ tramos + ajuste == servicio aéreo del desglose. */
  tramos_ajuste_usd: number;
  /** "Hora mínima 1.0 h" · "Sobrevuelo 0.5 h" · "Horas pactadas 2 h" · "Redondeo" · null cuando el ajuste es 0. */
  tramos_ajuste_motivo: string | null;
  /** `snapshot.tiempos`: vuelo + calzos + sobrevuelo (tiempo real cotizado). */
  horas_cotizadas_hr: number | null;
  vuelo_hr: number | null;
  calzos_hr: number | null;
  sobrevuelo_hr: number | null;
  /** Horas COBRADAS (`snapshot.tiempos.cobrable_hr` ?? `vuelo.tiempo_cobrable_hr`). */
  tiempo_cobrable_hr: number | null;
  hora_minima_aplicada: boolean;
  cobrable_override: boolean;

  // ---- (3) Desglose interno ----
  lineas: CotizacionInternaLineaPdf[];
  /** Solo las TUAS que SE COBRARON (pax × unitario nativo → USD). Las exentas no viajan. */
  tuas_cobradas: CotizacionInternaTuaCobradaPdf[];
  /** Servicio aéreo = horas cobrables × tarifa (`snapshot.totales.subtotal_vuelo_usd`). */
  subtotal_vuelo_usd: number;
  tuas_usd: number;
  extras_total_usd: number;
  viaticos_pernocta_usd: number;
  comision_vendedor_usd: number;
  comision_vendedor_nombre: string | null;
  /** 'FIJA' | 'POR_HORA' | null. */
  comision_vendedor_modo: string | null;
  comision_vendedor_tarifa_hr: number | null;
  /** IVA que grava la comisión (`ivaComisionVendedorUsd`). */
  iva_comision_vendedor_usd: number;
  /** Pago al vendedor = comisión + su IVA (`pagoVendedorUsd`); 0 en CANCELADO con comisión; null sin comisión. */
  pago_vendedor_usd: number | null;
  /** Línea AJUSTE tal cual (negativo = descuento; positivo = redondeo/pactado). */
  ajuste_final_usd: number;
  /** Descuento base capturado (positivo) y redondeo automático a $10 (`snapshot.meta`). */
  descuento_usd: number | null;
  redondeo_auto_usd: number | null;
  total_pactado_usd: number | null;
  comision_billpocket_pct: number | null;
  /** Subtotal pre-IVA = total − IVA (como el recibo del cliente). */
  subtotal_usd: number;
  /** Porcentaje (16, no 0.16). */
  iva_pct: number;
  iva_base_usd: number | null;
  iva_usd: number;
  iva_nota: string | null;
  total_usd: number;
  total_mxn: number | null;
  /** Renglones nativos en pesos dentro del total MXN (TUAS/extras en MXN). */
  mxn_nativos: number | null;
  version_motor: string | null;
  calculado_at: string | null;

  // ---- (4) Cobros ----
  cobros: CotizacionInternaCobroPdf[];
  /** `cobrosEnUsd` de todos los cobros (reembolsos restan). */
  total_cobrado_usd: number;
  cobros_sin_tc_count: number;
  cobros_sin_tc_mxn: number;
  /** Comisiones bancarias convertidas a USD con la misma regla. */
  comision_banco_usd: number;
  total_cobrado_neto_usd: number | null;
  /** total_usd − total_cobrado_usd (negativo = sobrecobro). */
  saldo_usd: number;
  cobrado_flag: boolean;
  /** Semáforo (espejo del panel): color + key + label. */
  semaforo_cobro: 'verde' | 'amarillo' | 'rojo' | 'gris';
  semaforo_cobro_key: string;
  semaforo_cobro_label: string;

  // ---- (5) Notas ----
  notas_cliente: string | null;
  notas_internas: string | null;

  // ---- (6) Pie ----
  /** ISO del instante de generación (pyservices lo pinta en hora Cancún). */
  generado: string;
  /** "YYYY-MM-DD HH:mm" ya en hora Cancún (`fechaHoraCancun`). */
  generado_cancun: string;
  generado_por: string | null;
}

export interface FacturaRecibidaParsed {
  uuid_fiscal: string | null;
  emisor_rfc: string | null;
  emisor_nombre: string | null;
  receptor_rfc: string | null;
  receptor_nombre: string | null;
  tipo_comprobante: string | null;
  subtotal: number | null;
  total: number | null;
  moneda: string | null;
  fecha_emision: string | null;
  conceptos_resumen: string | null;
  /**
   * ADITIVOS (5-oct-2026, API 0.0.57): atributos `Serie`/`Folio` del
   * `cfdi:Comprobante` (recortados; vacío ⇒ null). Un pyservices anterior NO
   * trae las llaves (`undefined`): `recibida-folio.util#serieFolioDelCfdi`
   * lo distingue para no sellar la relectura.
   */
  serie?: string | null;
  folio?: string | null;
}

/**
 * Respuesta de `POST /facturacion/leer-pdf-emitida` (pyservices
 * `LeerPdfEmitidaResponse`, 24-sep-2026). Todo opcional: cada PAC arma su
 * PDF distinto y el extractor es tolerante; `texto_extraido: false` = PDF
 * escaneado/cifrado/ilegible.
 */
export interface LeerPdfEmitidaResult {
  serie: string | null;
  folio: string | null;
  uuid: string | null;
  fecha_emision: string | null;
  emisor_rfc: string | null;
  emisor_nombre: string | null;
  receptor_rfc: string | null;
  receptor_nombre: string | null;
  subtotal: number | null;
  iva: number | null;
  total: number | null;
  moneda: string | null;
  metodo_pago: string | null;
  forma_pago: string | null;
  texto_extraido: boolean;
  paginas: number;
  avisos: string[];
}

/**
 * Tramo con coordenadas para el mapa de ruta de la cotización — nombres
 * exactos de `MapaPuntoPdf` (pyservices app/schemas/reportes.py). Es el
 * elemento de `CotizacionPdfRequest.mapa_puntos` y el body de
 * `POST /reportes/cotizacion/mapa-svg` (`{ mapa_puntos }`).
 */
export interface MapaPuntoPdfPayload {
  orden: number;
  origen_iata: string;
  destino_iata: string;
  o_lat: number;
  o_lon: number;
  d_lat: number;
  d_lon: number;
  es_ferry: boolean;
}

/**
 * Cliente HTTP del microservicio Python (vuelatour-pyservices).
 * Autentica con el header X-Internal-Token contra INTERNAL_SHARED_TOKEN
 * (misma configuración que el resto de clientes a pyservices).
 */
@Injectable()
export class PyservicesService {
  private readonly logger = new Logger(PyservicesService.name);

  /**
   * `configuracion` (2-oct-2026): modelo de IA configurado ⇒ header
   * `X-IA-Modelo` en TODA petición a pyservices. @Optional: los specs viejos
   * construyen el service sin él (⇒ sin header, todo como antes).
   */
  constructor(
    private readonly config: ConfigService<EnvVars, true>,
    @Optional()
    @Inject(forwardRef(() => ConfiguracionService))
    private readonly configuracion?: ConfiguracionService,
  ) {}

  /**
   * `{ 'X-IA-Modelo': id }` SOLO con modelo configurado; `{}` sin
   * `ConfiguracionService` o sin modelo (pyservices usa su ANTHROPIC_MODEL).
   * Nunca lanza y nunca tarda más de `TOPE_LECTURA_MODELO_IA_MS` (la
   * lectura del modelo es best-effort y con tope: corre ANTES del timer de
   * la petición, así que no le resta tiempo a pyservices).
   */
  private async headersModeloIa(): Promise<Record<string, string>> {
    if (!this.configuracion) return {};
    try {
      return await this.configuracion.headersModeloIa();
    } catch {
      return {};
    }
  }

  /**
   * Modelo DEFAULT de pyservices (`GET /ia/modelo` ⇒ `default_servidor`, su
   * ANTHROPIC_MODEL). Best-effort con tope de 5 s: un pyservices viejo
   * (404), caído, lento o sin configurar ⇒ `null` (la tarjeta del panel dice
   * «el del servidor» sin nombrarlo). Jamás lanza.
   */
  async modeloIaServidor(): Promise<string | null> {
    try {
      const buf = await this.getForBuffer('/ia/modelo', 5_000);
      const body = JSON.parse(buf.toString('utf8')) as {
        default_servidor?: unknown;
      } | null;
      const v = body?.default_servidor;
      const id = typeof v === 'string' ? v.trim() : '';
      return id && id.length <= 200 ? id : null;
    } catch (e) {
      this.logger.warn(
        `GET /ia/modelo de pyservices sin respuesta útil: ${e instanceof Error ? e.message : String(e)}`,
      );
      return null;
    }
  }

  async generateRepartoPdf(payload: RepartoPdfPayload): Promise<Buffer> {
    return this.postForBuffer('/pdf/reparto', payload);
  }

  /** Reporte mensual por avión en Excel (mismos datos del reparto). */
  async generateRepartoXlsx(payload: RepartoPdfPayload): Promise<Buffer> {
    return this.postForBuffer('/pdf/reparto-xlsx', payload);
  }

  /** Export genérico de cualquier tabla a Excel. */
  async generateTablaXlsx(payload: TablaXlsxPayload): Promise<Buffer> {
    return this.postForBuffer('/pdf/tabla-xlsx', payload);
  }

  /**
   * La MISMA tabla como JSON para la VISTA EN PANTALLA (11-dic-2026,
   * invariante 154; primer uso: el Balance de Air Shop). Mismo payload que
   * `generateTablaXlsx` + `archivo` (el nombre de la descarga) y `generado`:
   * pyservices arma UN libro y de él salen el .xlsx y este JSON.
   */
  async generateTablaLibro(payload: TablaLibroPayload): Promise<LibroVista> {
    return this.postForJson<LibroVista>('/pdf/tabla-libro', payload, 30_000);
  }

  /**
   * Excel de una REPOSICIÓN de caja chica (24-sep-2026). `null` = este
   * pyservices todavía no tiene el endpoint (404: deploy desfasado) — quien
   * llama cae al export genérico `generateTablaXlsx`, así el orden de deploy
   * API/pyservices no importa. Cualquier otro fallo se lanza tal cual.
   */
  async generateCajaChicaReposicionXlsx(
    payload: CajaChicaReposicionPayload,
  ): Promise<Buffer | null> {
    try {
      return await this.postForBuffer(
        '/reportes/caja-chica-reposicion.xlsx',
        payload,
      );
    } catch (e) {
      if (
        e instanceof BadGatewayException &&
        /pyservices respondio 404\b/.test(e.message)
      ) {
        return null;
      }
      throw e;
    }
  }

  /** Ensambla archivos (base64) en un .zip. */
  async generateZip(payload: ZipPayload): Promise<Buffer> {
    return this.postForBuffer('/pdf/zip', payload);
  }

  /** Reporte consolidado de un vuelo en PDF. */
  async generateReporteVueloPdf(payload: ReporteVueloPayload): Promise<Buffer> {
    return this.postForBuffer('/pdf/reporte-vuelo', payload);
  }

  /** Bitácoras de vuelo del avión (planeador / motor / hélice), una página por tira. */
  async generateBitacoraTacoPdf(payload: BitacoraTacoPayload): Promise<Buffer> {
    return this.postForBuffer('/pdf/bitacora-taco', payload);
  }

  /** Recibo de pago de UN cobro en PDF (documento NO fiscal). */
  async generateReciboPdf(payload: ReciboPdfPayload): Promise<Buffer> {
    return this.postForBuffer('/pdf/recibo', payload);
  }

  /** PDF único de una COTIZACIÓN DE GRUPO (total consolidado + anexo de flota). */
  async generateCotizacionGrupoPdf(
    payload: CotizacionGrupoPdfRequest,
  ): Promise<Buffer> {
    // Hasta 7 aviones con fotos: mismo tope que el PDF de cotización.
    return this.postForBuffer('/reportes/cotizacion-grupo', payload, 30_000);
  }

  /**
   * PDF «Cotización interna» (8-sep-2026): UNA hoja para la oficina con el
   * desglose completo (comisión, horas, cobros, gastos). Jamás al cliente.
   */
  async generateCotizacionInternaPdf(
    payload: CotizacionInternaPdfRequest,
  ): Promise<Buffer> {
    return this.postForBuffer('/reportes/cotizacion-interna', payload, 30_000);
  }

  /**
   * Vista previa HTML de la HOJA 1 de la cotización (rediseño del cotizador,
   * 8-sep-2026): MISMO payload que `/reportes/cotizacion` (sin fotos) y
   * MISMO `_build_html` de pyservices con `solo_hoja_1=True` (CSS de
   * pantalla, sin @page, sin WeasyPrint). Devuelve el HTML tal cual
   * (`text/html; charset=utf-8`); el API lo proxea con `Cache-Control:
   * no-store`.
   */
  async generateCotizacionPreviewHtml(payload: unknown): Promise<string> {
    const buf = await this.postForBuffer(
      '/reportes/cotizacion/preview-html',
      payload,
      30_000,
    );
    return buf.toString('utf8');
  }

  /**
   * CSS de la HOJA de cotización para el panel (form-as-document,
   * 8-sep-2026): `GET /reportes/cotizacion/hoja.css` = `_estilos_hoja()`
   * (Arimo incrustada + cuerpo de la hoja), EXACTAMENTE el mismo texto que
   * llevan el `<style>` del PDF y de la vista previa; todo selector cuelga de
   * `.cot-hoja`. Estático por deploy de pyservices: el API lo reexpone con
   * `Cache-Control: public, max-age=3600`.
   */
  async getCotizacionHojaCss(): Promise<string> {
    const buf = await this.getForBuffer(
      '/reportes/cotizacion/hoja.css',
      15_000,
    );
    return buf.toString('utf8');
  }

  /**
   * Mapa del itinerario como `<svg>` suelto (`POST /reportes/cotizacion/
   * mapa-svg`): el MISMO `_mapa_svg` del PDF sobre los MISMOS `mapa_puntos`
   * de `CotizacionPdfRequest`; el panel lo inyecta inline en su
   * `<div class="mapa">`. `null` cuando pyservices responde 204 (sin
   * puntos con coordenadas: la hoja no lleva mapa).
   */
  async generateCotizacionMapaSvg(
    mapaPuntos: MapaPuntoPdfPayload[],
  ): Promise<string | null> {
    const buf = await this.postForBuffer(
      '/reportes/cotizacion/mapa-svg',
      { mapa_puntos: mapaPuntos },
      15_000,
    );
    return buf.length === 0 ? null : buf.toString('utf8');
  }

  /** Libro «Dinero» del periodo (réplica del control manual del equipo). */
  async generateDineroXlsx(payload: DineroXlsxPayload): Promise<Buffer> {
    return this.postForBuffer('/pdf/dinero-xlsx', payload, 30_000);
  }

  /** Reporte consolidado de un vuelo en Excel. */
  async generateReporteVueloXlsx(
    payload: ReporteVueloPayload,
  ): Promise<Buffer> {
    return this.postForBuffer('/pdf/reporte-vuelo-xlsx', payload);
  }

  /** Balance mensual por avión en Excel — libro INDIVIDUAL: reporte horas,
   *  cobranza, combustible, Gastos Indirectos (= gastos_indirectos +
   *  otros_gastos, fusionados por pyservices desde el 2-sep-2026),
   *  refacciones, permisos, balance y pendientes de captura. */
  async generateBalanceAvionXlsx(
    payload: BalanceAvionPayload,
  ): Promise<Buffer> {
    // Libro grande (1 fila por vuelo + 3 ledgers): tope de 30s como el resto
    // de renders pesados (quotes-pdf) para no colgar el request del panel.
    return this.postForBuffer('/pdf/balance-avion-xlsx', payload, 30_000);
  }

  /** Balance VuelaTour de toda la flota en Excel; `payload.variante` elige
   *  el libro: 'mensual' (el de siempre) o 'general' (costo por hora). */
  async generateBalanceGeneralXlsx(
    payload: BalanceGeneralPayload,
  ): Promise<Buffer> {
    // Varios libros completos en un workbook: tope más holgado.
    return this.postForBuffer('/pdf/balance-general-xlsx', payload, 60_000);
  }

  /** El MISMO libro individual como JSON para la VISTA EN PANTALLA
   *  (12-oct-2026): hojas, celdas con el número del API y su texto
   *  formateado, fórmulas visibles, estilos y notas. Mismo payload y mismo
   *  tope que el .xlsx. */
  async generateBalanceAvionLibro(
    payload: BalanceAvionPayload,
  ): Promise<LibroVista> {
    return this.postForJson<LibroVista>(
      '/pdf/balance-avion-libro',
      payload,
      30_000,
    );
  }

  /** El MISMO libro de flota («Balance mensual» / «Balance general» según
   *  `payload.variante`) como JSON para la vista en pantalla (12-oct-2026). */
  async generateBalanceGeneralLibro(
    payload: BalanceGeneralPayload,
  ): Promise<LibroVista> {
    return this.postForJson<LibroVista>(
      '/pdf/balance-general-libro',
      payload,
      60_000,
    );
  }

  /** Plantilla Excel de carga masiva de combustibles (catálogos → listas). */
  async generarPlantillaCombustible(
    payload: PlantillaCombustiblePayload,
  ): Promise<Buffer> {
    return this.postForBuffer('/gastos/plantilla-combustible', payload);
  }

  /**
   * Parsea el Excel de carga masiva de combustibles. Devuelve filas CRUDAS:
   * la validación de negocio vive en el API (expenses/combustible-masivo).
   */
  async parseCombustible(
    archivoBase64: string,
    filename: string,
  ): Promise<ParseCombustibleResult> {
    return this.postForJson<ParseCombustibleResult>(
      '/gastos/parse-combustible',
      { archivo_base64: archivoBase64, filename },
    );
  }

  /** Plantilla Excel del alta masiva de inventario (categorías → listas). */
  async generarPlantillaInventario(
    payload: PlantillaInventarioPayload,
  ): Promise<Buffer> {
    return this.postForBuffer('/inventario/plantilla', payload);
  }

  /**
   * Parsea el Excel/CSV del alta masiva de inventario. Devuelve filas CRUDAS:
   * la validación de negocio vive en el API (inventory/inventario-masivo).
   */
  async parseInventario(
    archivoBase64: string,
    filename: string,
  ): Promise<ParseInventarioResult> {
    return this.postForJson<ParseInventarioResult>('/inventario/parse', {
      archivo_base64: archivoBase64,
      filename,
    });
  }

  /** Parsea un CFDI recibido (XML de proveedor) y devuelve sus datos. */
  async parseFacturaRecibida(xmlB64: string): Promise<FacturaRecibidaParsed> {
    return this.postForJson<FacturaRecibidaParsed>(
      '/facturacion/parse-recibida',
      {
        xml_b64: xmlB64,
      },
    );
  }

  /**
   * Lee una factura EMITIDA en PDF (24-sep-2026, registro de facturas
   * emitidas): pypdf + regex en pyservices, determinista y SIN IA. Timeout
   * 30 s (pyservices corta pypdf a los 20 s). Quien llama lo envuelve en
   * try/catch ⇒ aviso `PDF_NO_LEIDO` (nunca 500): un pyservices viejo (404),
   * caído o lento solo deja los campos vacíos para capturar a mano.
   */
  async leerPdfEmitida(pdfB64: string): Promise<LeerPdfEmitidaResult> {
    return this.postForJson<LeerPdfEmitidaResult>(
      '/facturacion/leer-pdf-emitida',
      { pdf_b64: pdfB64 },
      30_000,
    );
  }

  /** Sugerencia IA gasto→vuelo (elige entre candidatos deterministas). */
  async sugerirGastoVuelo(
    payload: GastoVueloSugerenciaPayload,
  ): Promise<GastoVueloSugerenciaResult | null> {
    try {
      return await this.postForJson<GastoVueloSugerenciaResult>(
        '/gastos/sugerir-vuelo',
        payload,
      );
    } catch (err) {
      this.logger.warn(
        `sugerirGastoVuelo falló: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  /**
   * POST JSON con timeout (default 60s): sin él, un pyservices colgado dejaba
   * el request del panel esperando para siempre (sin AbortController no hay
   * tope del lado Node).
   */
  private async postForJson<T>(
    path: string,
    body: unknown,
    timeoutMs = 60_000,
  ): Promise<T> {
    const baseUrl = this.config
      .get('PYSERVICES_BASE_URL', { infer: true })
      .replace(/\/+$/, '');
    const token = this.config.get('INTERNAL_SHARED_TOKEN', { infer: true });
    if (!baseUrl || !token) {
      throw new ServiceUnavailableException(
        'pyservices no configurado (PYSERVICES_BASE_URL / INTERNAL_SHARED_TOKEN)',
      );
    }
    const modeloIa = await this.headersModeloIa();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Internal-Token': token,
          ...modeloIa,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      }).catch((e: unknown) => {
        if (controller.signal.aborted) {
          throw new BadGatewayException(
            `pyservices no respondio en ${Math.round(timeoutMs / 1000)}s (${path})`,
          );
        }
        const msg = e instanceof Error ? e.message : 'error de red';
        throw new BadGatewayException(
          `No se pudo contactar a pyservices: ${msg}`,
        );
      });
      if (!res.ok) {
        const detalle = await res.text().catch(() => '');
        throw new BadGatewayException(
          `pyservices respondio ${res.status}: ${detalle.slice(0, 300)}`,
        );
      }
      return (await res.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  /** POST que devuelve binario (PDF/Excel/zip). Timeout default 60s. */
  private async postForBuffer(
    path: string,
    body: unknown,
    timeoutMs = 60_000,
  ): Promise<Buffer> {
    return this.fetchBuffer(path, { method: 'POST', body }, timeoutMs);
  }

  /** GET que devuelve el cuerpo crudo (CSS/texto estático). Timeout default 60s. */
  private async getForBuffer(
    path: string,
    timeoutMs = 60_000,
  ): Promise<Buffer> {
    return this.fetchBuffer(path, { method: 'GET' }, timeoutMs);
  }

  /**
   * Request con timeout que devuelve el cuerpo crudo. Misma autenticación y
   * misma traducción de fallos que `postForJson` (502 con detalle; 503 sin
   * configuración). Un 204 llega como Buffer vacío (el llamador decide).
   */
  private async fetchBuffer(
    path: string,
    req: { method: 'GET' | 'POST'; body?: unknown },
    timeoutMs: number,
  ): Promise<Buffer> {
    const baseUrl = this.config
      .get('PYSERVICES_BASE_URL', { infer: true })
      .replace(/\/+$/, '');
    const token = this.config.get('INTERNAL_SHARED_TOKEN', { infer: true });
    if (!baseUrl || !token) {
      throw new ServiceUnavailableException(
        'pyservices no configurado (PYSERVICES_BASE_URL / INTERNAL_SHARED_TOKEN)',
      );
    }

    const modeloIa = await this.headersModeloIa();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${baseUrl}${path}`, {
        method: req.method,
        headers: {
          ...(req.method === 'POST'
            ? { 'Content-Type': 'application/json' }
            : {}),
          'X-Internal-Token': token,
          ...modeloIa,
        },
        ...(req.method === 'POST' ? { body: JSON.stringify(req.body) } : {}),
        signal: controller.signal,
      }).catch((e: unknown) => {
        if (controller.signal.aborted) {
          throw new BadGatewayException(
            `pyservices no respondio en ${Math.round(timeoutMs / 1000)}s (${path})`,
          );
        }
        const msg = e instanceof Error ? e.message : 'error de red';
        throw new BadGatewayException(
          `No se pudo contactar a pyservices: ${msg}`,
        );
      });

      if (!res.ok) {
        const detalle = await res.text().catch(() => '');
        throw new BadGatewayException(
          `pyservices respondio ${res.status}: ${detalle.slice(0, 300)}`,
        );
      }

      const arrayBuffer = await res.arrayBuffer();
      return Buffer.from(arrayBuffer);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Cardex de un ítem de inventario en formato LIBRO (réplica del cuaderno
   * del cliente): bloque ENTRADAS | bloque SALIDAS con venta y ganancia.
   * El payload llega YA calculado del API (pyservices solo renderiza).
   */
  async generateCardexLibroXlsx(payload: CardexLibroPayload): Promise<Buffer> {
    return this.postForBuffer('/pdf/cardex-libro-xlsx', payload);
  }
}

// ===== Cardex formato libro (venta de refacciones, 29-ago-2026) =====

/** Fila del bloque ENTRADAS del cardex libro (montos en MXN). */
export interface CardexLibroEntradaPayload {
  fecha: string;
  cantidad: number;
  /** Ítem + referencia/proveedor (DEVOLUCION/AJUSTE llegan con su prefijo). */
  descripcion: string;
  valor_compra_unitario: number | null;
  valor_compra_total: number | null;
  /** Stock corriente DESPUÉS de este movimiento. */
  stock_despues: number;
}

/** Fila del bloque SALIDAS del cardex libro (montos en MXN). */
export interface CardexLibroSalidaPayload {
  fecha: string;
  cantidad: number;
  descripcion: string;
  /** Precio al que se vendió (o el costo si la salida fue "a costo"). */
  venta_unitaria: number | null;
  venta_total: number | null;
  /** Stock corriente DESPUÉS de la salida. */
  remanente: number;
  /** Venta total MXN − costo MXN de la salida (último precio de compra). */
  ganancia: number | null;
  /** Matrícula del avión, 'FLOTA' en salidas para toda la flota. */
  vendido_a: string;
}

export interface CardexLibroPayload {
  titulo: string;
  item_nombre: string;
  numero_parte?: string | null;
  unidad?: string | null;
  /** Fecha de generación (día Cancún, YYYY-MM-DD). */
  generado?: string | null;
  /** Moneda de TODOS los montos del libro (hoy siempre 'MXN'). */
  moneda: string;
  /**
   * ADITIVO (0.0.36): nota del subtítulo — de qué T.C. salen los pesos y
   * cuál es el costo. pyservices viejo la ignora.
   */
  nota?: string | null;
  entradas: CardexLibroEntradaPayload[];
  salidas: CardexLibroSalidaPayload[];
  /**
   * ADITIVOS (18-oct-2026, pedido del cliente: el cardex «en forma de lista
   * por orden de fecha» con «stock inicio del mes y stock final del mes y
   * cantidad de unidades vendidas»). Con `movimientos` pyservices pinta el
   * formato nuevo; uno previo los ignora y pinta ENTRADAS | SALIDAS.
   */
  movimientos?: CardexLibroMovimientoPayload[];
  meses?: CardexLibroMesPayload[];
  total_compra: number;
  total_venta: number;
  total_ganancia: number;
}

/** Una fila de la lista por fecha (montos en la moneda del libro, MXN). */
export interface CardexLibroMovimientoPayload {
  fecha: string;
  /** YYYY-MM (agrupa la lista por mes). */
  mes: string;
  /** TRASPASO (27-oct-2026, invariante 111): fila sin entra/sale ni montos
   *  (pyservices la rotula «Traspaso» con su detalle «origen → destino»). */
  tipo: 'ENTRADA' | 'DEVOLUCION' | 'AJUSTE' | 'SALIDA' | 'TRASPASO';
  /** «Aircraft Spruce · ref F-12» / «XA-VGV» / «Toda la flota · a costo». */
  detalle: string;
  entra: number | null;
  sale: number | null;
  /** Stock después del movimiento. */
  existencia: number;
  precio_unitario: number | null;
  total: number | null;
  ganancia: number | null;
  a_costo: boolean;
}

/** Un renglón del resumen por mes. */
export interface CardexLibroMesPayload {
  mes: string;
  /** «Septiembre 2026» / «Octubre 2026 (en curso)». */
  etiqueta: string;
  stock_inicio: number;
  entradas: number;
  compras: number;
  unidades_vendidas: number;
  stock_final: number;
  movimientos: number;
  vendido: number | null;
  ganancia: number | null;
  en_curso: boolean;
}
