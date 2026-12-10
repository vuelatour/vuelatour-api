import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';
import {
  diaTcOficialIngreso,
  filaLibroDeIngreso,
  gastosLigadosDelLibro,
  leerIngresosDeResultado,
  partirIngresosPorAvion,
  usdDeIngresoAvion,
  type ConversionIngreso,
  type IngresoParaLibro,
  type IngresosDeResultadoPartidos,
  type ParteGastoCargada,
} from '../../common/ingreso-resultado.util';
// INGRESO ASIGNADO A UN AVIÓN (13-oct-2026, API 0.0.75, invariante 67): hoja
// «Otros ingresos» del libro de cada avión y su consolidada del general
// (puro, con spec). `buildHoja` NO se toca. Desde el 0.0.77 (decisión del
// cliente del 14-oct-2026) cada ingreso se convierte con la fuente única
// `usdDeIngresoAvion` (la MISMA del reparto y del tablero).
import {
  fusionarOtrosIngresosFlota,
  hojaOtrosIngresosAvion,
} from './otros-ingresos-avion.util';
import { AircraftService } from './aircraft.service';
import {
  TipoCambioService,
  type TipoCambioDetalle,
} from '../tipo-cambio/tipo-cambio.service';
import {
  CATEGORIA_COMISARIATO,
  CATEGORIA_OTROS_DIRECTOS_VUELO,
  CATEGORIA_OTROS_MOVIMIENTOS,
  CATEGORIA_NOMINA,
  CATEGORIAS_GASTO_EMPRESA,
  CATEGORIAS_GASTO_FUERA_DEL_AVION,
  categoriaEsPagoVendedor,
  etiquetaCategoriaGasto,
} from '../../common/categoria-gasto.util';
import {
  COLUMNA_UNIDAD_NEGOCIO,
  TIENDA_LLEVA_SU_BALANCE,
  UNIDAD_TIENDA,
} from '../../common/unidad-negocio.util';
// «OTROS MOVIMIENTOS (VUELATOUR)» como gasto (23-oct-2026, invariante 107):
// gramática única del concepto, clave de la suelta y orden (compartida con
// el Libro Dinero).
import {
  CLAVE_SUELTA_OTROS_MOVIMIENTOS,
  conceptoOtroMovimiento,
  esOtroMovimiento,
  ordenarOtrosMovimientos,
} from '../../common/otros-movimientos.util';
// NÓMINA SIN REPARTIR (16-oct-2026, invariante 91): sumas y texto del aviso.
import {
  pendienteBalanceNominaSinRepartir,
  resumenNominaSinRepartir,
} from '../../common/nomina-sin-repartir.util';
import {
  etiquetaGastoPagoOperador,
  pagoOperadorExternoEnGastos,
} from '../../common/costo-externo.util';
import {
  contarPagosVendedor,
  motivoSinLineaComision,
  pagosVendedorDeVuelo,
  type GastoPagoVendedorRow,
} from '../../common/pago-vendedor.util';
import { etiquetaMedioPago } from '../../common/medio-pago.util';
import { etiquetaMetodoCobro } from '../../common/metodo-cobro.util';
import {
  METODO_COBRO_UTILIDADES,
  claveCobroUtilidades,
  etiquetasUtilidadesDeVuelos,
  vuelosDeEntregas,
  type VueloDeEntrega,
} from '../../common/cobro-utilidades.util';
import { etiquetaCobradoCon } from '../../common/cobro-etiqueta.util';
import {
  esEmbedNoResuelto,
  fetchNombresUsuarios,
  nombreDeRelacionUsuario,
} from '../../common/registrado-por.util';
import { cobrosEnUsd } from '../../common/cobros-usd.util';
// ENTREGAS A SOCIOS EN EL BALANCE (21-oct-2026, invariante 100): lo YA
// entregado a cada socio «por este avión» en los meses del periodo, con la
// MISMA regla de la pantalla por avión del reparto — el lector ÚNICO de la
// cuenta corriente (sonda de la migración 20261020000006) y los helpers
// PUROS de la entrega (`aPagoSocio` da los pesos que descuenta cada una).
import {
  SIN_MIGRACION,
  lectorCuentaSocios,
} from '../profit-sharing/reparto-cuenta.lector';
import { mesesEntre } from '../profit-sharing/reparto-cuenta.util';
import {
  aPagoSocio,
  mesAcreditadoDeEntrega,
  type RepartoPagoRow,
} from '../profit-sharing/reparto-pago.util';
import {
  descuentaReservaSocio,
  reservaOverhaulDelPeriodo,
  type TarifaReservaVigente,
  type TramoReservaOverhaul,
} from '../../common/reserva-overhaul.util';
import { leerTarifasReserva } from '../../common/reserva-overhaul.lector';
import { pendienteCobro } from '../../common/semaforo-cobro.util';
import { totalMxnDeVuelo } from '../../common/tc.util';
import {
  CATS_SIN_TUA_EMBEBIDO,
  CONCEPTO_EXTENSION_PAGADA,
  NOTA_TUA_CERO_OFICINA,
  SUFIJO_TUA_FIJADA_OFICINA,
  esExtension,
  partesDeGasto,
  trasladosPagadosDeGasto,
  tuaAnuladaPorOficina,
  tuaIncluidaDe,
} from '../../common/desglose-gasto.util';
// «TUA incluida» de la oficina (13-oct-2026, invariante 66): sonda ÚNICA de
// `gasto.tua_incluida` (solo las lecturas que alimentan la separación).
import {
  colTuaIncluida,
  tuaIncluidaDisponible,
} from '../../common/tua-incluida-disponible.util';
// CONSECUTIVO del vuelo por cliente (23-oct-2026, invariante 106): columna
// propia de los documentos (lector único best-effort); el ID ya no se imprime.
import { consecutivosClienteDeVuelos } from '../../common/clave-cliente-lectura.util';
import {
  colsTacoOmitido,
  tacoOmitidoDisponible,
} from '../../common/taco-omitido-disponible.util';
import {
  esTramoOmitido,
  idsOmitidoPor,
  textoTacoOmitido,
} from '../../common/taco-omitido.util';
import {
  claveLibro,
  claveOtrosMovimientos,
} from '../../common/clave-cliente.util';
import { fetchRepartos } from '../../common/gasto-reparto.util';
import {
  exigirPeriodoDesdeInicio,
  inicioOficialDe,
} from '../../common/inicio-oficial.util';
// Conjuntos y lectores COMPARTIDOS con el espejo de Conciliación
// (`ubicacion-balance-gasto.util`, 13-oct-2026, invariante 72).
import {
  avionDeGastoEmbebido,
  embebido,
  esVueloExternoSinAvion,
  HOJAS_APARTE_BALANCE as HOJAS_APARTE,
  PARCIAL_A_INDIRECTOS,
  parcialEntraAlAvion,
  vueloEmbebido,
} from '../../common/hojas-balance.util';
import {
  cobradoParteAvion,
  cobradoParteVuelatour,
  ivaComisionVendedorUsd,
  pagoVendedorUsd,
  sobrecobroUsd,
  particionIngresoVuelo,
  type ParticionIngreso,
} from '../../common/ingreso-vuelo.util';
import {
  avionDelGasto,
  avionQueReporta,
  factorDe,
  parteFilaDeCobro,
  participacionPorAeronave,
  repartirUsd,
  type ParticipacionAeronave,
} from '../../common/participacion-aeronave.util';
import {
  PyservicesService,
  type BalanceAfacPagoPayload,
  type BalanceAvionCobroPayload,
  type BalanceAvionGastoFilaPayload,
  type BalanceAvionHojaGastosPayload,
  type BalanceVinculoGastoPayload,
  type BalanceAvionPayload,
  type BalanceAvionSocioPayload,
  type BalanceVueloUtilidadesPayload,
  type BalanceGeneralPayload,
  type BalanceAvionVueloPayload,
  type BalanceGeneralResumenFilaPayload,
  type BalanceHojaOtrosMovimientosPayload,
  type BalanceOtroMovimientoFilaPayload,
} from '../pyservices/pyservices.service';
import type { LibroVista } from '../pyservices/libro-vista.types';
// AFAC POR VUELO — reservado vs costo real (16-oct-2026, API 0.0.89,
// invariante 90; SUPERSEDE las filas «AFAC · matrícula» de la invariante
// 62): filas por vuelo (fuente única pura), la marca «Pago de AFAC» del
// gasto y su lector, todo detrás de la sonda de la migración 20261016000005.
import { filasAfacPorVuelo } from './afac-por-vuelo.util';
import {
  afacRealDisponible,
  colPagoAfac,
} from '../../common/afac-real-disponible.util';
import { esPagoAfac } from '../../common/afac-real.util';
import {
  leerAfacDeVuelos,
  leerAfacRealesDelPeriodo,
  leerMesContableDeVuelos,
} from '../../common/afac-real.lector';
import {
  cierreDelGeneral,
  aplicarFilaSombra,
  aplicarFilaViene,
  itemCierreDeFila,
  leyendaPasariaBalance,
  leyendaSombraBalance,
  marcarFilaNormal,
  pendienteVuelosQuePasan,
  type BalanceCierrePayload,
  type BalanceCierreVueloPayload,
} from './cierre-balance.util';
import { cierreMesDisponible } from '../../common/cierre-mes-disponible.util';
import {
  colPeriodoContable,
  colsVueloContable,
} from '../../common/filtro-periodo-contable.util';
import {
  decisionDiferir,
  leyendaPasara,
  leyendaVieneDe,
  mesCalendarioDeRango,
  mesContableDeVuelo,
  mesesPermitidosDelVuelo,
  mesRealDeVuelo,
  mesSiguienteDe,
  origenDeVuelo,
  papelContableEnPeriodo,
  rangoDelMes,
  salidaDeVuelo,
  vueloDiferido,
  type DecisionDiferir,
  type EstadoMesFlota,
} from '../../common/mes-contable.util';
import {
  bloqueCierreAvion,
  cierresCerrados,
  leerCierresMes,
  leerDiferimientos,
  resumenCierreFlota,
} from '../../common/cierre-mes.lector';

import { InventoryService } from '../inventory/inventory.service';
// Detalle de una salida de bodega SIN precio de compra ni de venta
// (19-oct-2026, invariante 8 «el socio no ve el margen»): puro, con spec.
import { detalleSinPreciosDeBodega } from '../../common/detalle-salida-bodega.util';
// Costo de cada salida de bodega en la hoja «refacciones» (25-sep-2026):
// puro, con spec; el costo sale del util del inventario (fuente única).
import {
  adjuntarLigasRefacciones,
  costoMxnDeFilaRefaccion,
} from './refacciones-costo.util';
import { etiquetasFacturaDeVuelos } from '../flights/factura-cliente-etiquetas';
// Bloque «VUELATOUR (empresa)» de la hoja «balance» del general (6-oct-2026):
// aritmética pura, con spec.
import {
  armarBalanceEmpresa,
  externosParaEmpresa,
  movimientosConTc,
  participacionesEmpresa,
} from './balance-empresa.util';
// «Balance mensual» / «Balance general» (6-oct-2026, API 0.0.64): `modo` de
// la descarga = `variante` del payload; solo cambia la presentación.
import {
  MENSAJE_MODO_BALANCE_INVALIDO,
  MODO_BALANCE_GENERAL_DEFAULT,
  esModoBalanceGeneral,
  type ModoBalanceGeneral,
} from './balance-general-modo.util';
// COMISIONES A CARGO DEL AVIÓN (6-oct-2026, API 0.0.65): vigencia por
// configuración y la aritmética en la fuente única pura (la misma del
// reparto a socios). 13-oct-2026 (API 0.0.74, invariante 61): la comisión
// del vendedor resta SOLO como gasto real, en DOS categorías — la
// «(VuelaTour)» la paga VuelaTour; la «(avión)» la carga el avión del vuelo
// y en «otros movimientos» sale con egreso $0.00 «a cargo del avión …»
// (gramática única `egresoPagoVendedorDeVuelo`).
import {
  CONFIG_COMISIONES_AL_AVION_DESDE,
  ConfiguracionService,
} from '../configuracion/configuracion.service';
import {
  COMISIONES_AL_AVION_DESDE_DEFAULT,
  SUFIJO_COMISION_BANCO_PARTE_VUELATOUR,
  aplicaComisionesAlAvion,
  comisionesDelVuelo,
  egresoPagoVendedorDeVuelo,
  motivoPagoVendedorAvionSinCargo,
  textoPendienteCapturaVendedor,
  textoPendientePagoVendedorAvionSinCargo,
  textoPendienteVendedorSinTc,
  type ComisionVendedorDeAvion,
  type ComisionesDelVuelo,
} from '../../common/comisiones-avion.util';
import { diaDDMMAAAA } from '../../common/fecha-cancun.util';

/** Columnas del vuelo que consume el balance (nombres reales de la tabla). */
const VUELO_COLS =
  'id, folio, cliente_id, aeronave_id, estado, tipo, es_externo, operador_externo, costo_externo_usd, fecha_vuelo, fecha_solicitud, fecha_traslado_final, origen_iata, destino_iata, tiempo_cobrable_hr, tarifa_hora_usd, iva_pct, iva_usd, subtotal_vuelo_usd, ajuste_final_usd, tuas_usd, extras_total_usd, viaticos_pernocta_usd, monto_total_usd, monto_total_mxn, tc_usd_mxn, comision_vendedor_usd, comision_vendedor_nombre, cobrado, calculo_snapshot';

// Mapeo de categorías de gasto por vuelo (contrato del balance):
// GAS aparte (litros/$ x litro); PERMISO a la hoja "permisos" e INDIRECTO a
// la hoja "Gastos Indirectos".
// TUAS (regla 28-ago-2026): SOLO nota en la celda de OPERACIÓN — no suman en
// OP ni restan en ninguna hoja (el par TUA cobrado↔pagado vive en la pestaña
// "Otros movimientos" del Balance general).
// Regla del cliente (27 jul 2026, ajustada el mismo día): cada gasto va a su
// columna POR CATEGORÍA sin importar el medio de pago (un taxi en efectivo es
// PILOTO). Mover algo más a OTROS es decisión manual (se recategoriza el
// gasto). REFACCION va a OPERACIONES. GAS conserva SIEMPRE su columna
// (litros/precio). El medio EFECTIVO solo se señala como "(efectivo)" en la
// nota de la celda.
const CAT_PILOTO = new Set(['COMIDA', 'HOTEL', 'TAXI', 'PILOTO_EXTERNO']);
/** «(efectivo)» informativo de la nota de la celda; el efectivo de la
 *  empresa (20-oct-2026, invariante 97) se dice aparte. */
const sufijoEfectivo = (medio: string | null | undefined): string =>
  medio === 'EFECTIVO'
    ? ' (efectivo)'
    : medio === 'EFECTIVO_EMPRESA'
      ? ' (efectivo de la empresa)'
      : '';
// OTROS de la fila del vuelo = FBO (regla 27-jul; OTRO salió el 11-sep-2026:
// ver CAT_EMPRESA — la categoría OTRO ya no resta en el avión) + COMISARIATO
// (13-oct-2026, pedido del cliente: snacks/bebidas de los PASAJEROS como
// costo directo del vuelo, invariante 63). COMISARIATO está en
// CATS_SIN_TUA_EMBEBIDO ⇒ `separarPartes` da null y entra ENTERO aquí.
// «Otros gastos directos del vuelo» (20-oct-2026, invariante 97): igual.
const CAT_OTROS = new Set([
  'FBO',
  CATEGORIA_COMISARIATO,
  CATEGORIA_OTROS_DIRECTOS_VUELO,
]);
/**
 * LA CATEGORÍA MANDA SOBRE EL VUELO (regla del cliente, 11-sep-2026).
 *
 * Estas categorías son gasto de la EMPRESA VuelaTour, no del avión: van
 * SIEMPRE a la hoja "otros gastos" del Balance general VuelaTour AUNQUE el
 * gasto traiga vuelo o aeronave sellados (antes, un OTRO con vuelo caía en
 * la columna OTROS de la fila del vuelo — regla del 27-jul — y un NOMINA
 * sellado a un avión caía en sus "Gastos Indirectos"). El vuelo queda como
 * REFERENCIA en el detalle ("· vuelo #123"), nunca como dinero del avión:
 * NO restan en la fila del vuelo, ni en las hojas del libro, ni en la
 * cascada de `utilidad_despues_usd`.
 *
 * Excepciones que NO cambian:
 *  - `PERSONAL_DUENO` sigue FUERA del dinero de la empresa (ni aquí ni allá).
 *  - `GAS` sigue en la hoja "combustible" del avión (eje fecha_gasto).
 *  - El REPARTO MANUAL (`gasto_reparto`) sigue GANANDO: los parciales viven
 *    en las hojas de sus aviones y solo el REMANENTE es de la empresa.
 *
 * FUENTE ÚNICA `CATEGORIAS_GASTO_EMPRESA` (categoria-gasto.util.ts): se
 * DERIVA del destino "Otros gastos (Balance general VuelaTour)" de
 * `CATEGORIA_GASTO_DESTINO` — una categoría nueva con ese destino entra sola
 * (antes eran dos listas a mano y olvidar una movía dinero en silencio). Su
 * spec congela la membresía de hoy: OTRO, NOMINA, GASOLINA, FIJO, VISITA.
 */
const CAT_EMPRESA = CATEGORIAS_GASTO_EMPRESA;
/**
 * NO SON COSTO GENÉRICO DEL AVIÓN aunque traigan vuelo/avión sellados
 * (28-sep-2026): `CAT_EMPRESA` ∪ las DOS categorías del pago al vendedor
 * (13-oct-2026, invariante 61). La «(VuelaTour)» es dinero de VuelaTour que
 * vive en «otros movimientos» del general, apareado con la comisión cobrada
 * (invariante 31); la «(avión)» resta en el avión SOLO por la columna
 * COMISIONES (`comisionesDelVuelo`), nunca por las columnas genéricas — las
 * dos quedan fuera de la fila del vuelo, del aviso de doble costo del
 * externo, del pendiente de fechas fuera del periodo y de "Gastos
 * Indirectos" (sin cambio de código: la unión del Set ya las cubre). Donde
 * se arma la hoja «otros gastos» se sigue usando `CAT_EMPRESA`: ninguna
 * comisión va ahí.
 */
const CAT_FUERA_DEL_AVION = CATEGORIAS_GASTO_FUERA_DEL_AVION;
/**
 * Diferencia (en HORAS) a partir de la cual la hoja "pendientes de captura"
 * ANOTA que se voló más de lo cobrado. Regla del cliente (11-sep-2026):
 * cobrar horas CERRADAS es normal (se cobran 4.0 y se vuelan 4.3), así que
 * media hora es el umbral de lo que vale la pena mirar — y el texto es una
 * NOTA, no una tarea ("solo informativo"): nadie tiene que recotizar. Antes
 * el umbral era 0.01 hr con el texto "recotizar con las horas reales" y el
 * aviso salía en casi todos los vuelos, tapando los pendientes reales.
 */
const UMBRAL_HORAS_INFORMATIVO = 0.5;
// Etiquetas humanas de categoría (nota de celda, pendientes, columna
// CATEGORÍA de las hojas, concepto de Otros movimientos): fuente única
// `etiquetaCategoriaGasto` (src/common/categoria-gasto.util.ts, 2-sep-2026).
// Solo presentación: la clasificación por hoja/columna usa la categoría
// CRUDA, nunca la etiqueta.

interface VueloRow {
  id: string;
  folio: number | null;
  cliente_id: string | null;
  /** CIERRE DE MES (invariante 89): solo con la migración. */
  periodo_contable?: string | null;
  fecha_contable?: string | null;
  aeronave_id: string | null;
  estado: string;
  tipo: string | null;
  es_externo: boolean | null;
  /** Vuelo cubierto por un operador AJENO: quién (texto libre, p. ej. la
   *  matrícula XA-TYV) y lo que VuelaTour le paga en USD. Vive en el vuelo,
   *  NO en `gasto` — misma fuente que el reporte por vuelo y el reparto. */
  operador_externo?: string | null;
  costo_externo_usd?: string | number | null;
  fecha_vuelo: string | null;
  /** Día de la cotización: base del TC oficial de respaldo (27-ago). */
  fecha_solicitud?: string | null;
  fecha_traslado_final: string | null;
  origen_iata: string | null;
  destino_iata: string | null;
  tiempo_cobrable_hr: string | number | null;
  tarifa_hora_usd: string | number | null;
  /** % de IVA de la cotización (fracción, ej. 0.16). */
  iva_pct?: string | number | null;
  iva_usd: string | number | null;
  /** Componentes del desglose (columnas persistidas): respaldo de la
   *  partición del ingreso cuando no hay snapshot v1.3. */
  subtotal_vuelo_usd?: string | number | null;
  ajuste_final_usd?: string | number | null;
  tuas_usd?: string | number | null;
  extras_total_usd?: string | number | null;
  viaticos_pernocta_usd?: string | number | null;
  monto_total_usd: string | number | null;
  monto_total_mxn: string | number | null;
  tc_usd_mxn: string | number | null;
  comision_vendedor_usd: string | number | null;
  /** Quién cobra la comisión del vendedor (nota de COMISIONES, 0.0.65). */
  comision_vendedor_nombre?: string | null;
  cobrado: boolean | null;
  /** Snapshot del cotizador v1.3 (jsonb): desglose canónico e IVA. */
  calculo_snapshot?: unknown;
}

interface EscalaRow {
  id: string;
  vuelo_id: string;
  orden: number;
  origen_iata: string | null;
  destino_iata: string | null;
  taco_salida: string | number | null;
  taco_llegada: string | number | null;
  aeronave_id: string | null;
  /**
   * Tramo cancelado. La consulta los TRAE (verificación 28-ago): el mapa
   * escala→avión de `avionDelGasto` debe incluirlos (un gasto ligado a un
   * tramo cancelado sigue siendo de ese avión) y `participacionPorAeronave`
   * los excluye por su cuenta. Todo lo demás del libro (ruta, orden, horas,
   * tacos, recotizar) filtra `cancelada_at == null` localmente.
   */
  cancelada_at?: string | null;
  /** Tramo operativo (ferry / posicionamiento / parada técnica): no vende —
   *  no reparte la venta multi-avión (`participacionPorAeronave`). */
  solo_operativa?: boolean | null;
  es_ferry?: boolean | null;
  fecha_salida_plan: string | null;
  /** Observaciones del equipo sobre las lecturas (Tacómetros en vivo). */
  taco_salida_obs: string | null;
  taco_llegada_obs: string | null;
  taco_obs_updated_by: string | null;
  taco_obs_updated_at: string | null;
  /** Tacómetro OMITIDO por la oficina (invariante 79); ausentes sin migración. */
  taco_omitido_at?: string | null;
  taco_omitido_por?: string | null;
  taco_omitido_motivo?: string | null;
}

interface CobroRow {
  vuelo_id: string;
  monto: string | number | null;
  moneda: string | null;
  tc_usd_mxn: string | number | null;
  metodo_cobro: string | null;
  fecha_cobro: string | null;
  /** Comisión bancaria del cobro, en la MONEDA del cobro. */
  comision_banco_monto?: string | number | null;
  comision_banco_pct?: string | number | null;
  cuenta_destino?: string | null;
  /** Quién CAPTURÓ el cobro (FK a `usuario`). */
  registrado_por?: string | null;
  /**
   * Embed `registro:usuario!registrado_por(nombre)` (6-oct-2026): objeto,
   * arreglo de uno o null. Se lee SOLO con `nombreDeRelacionUsuario`.
   */
  registro?: unknown;
  /**
   * Cobro CON UTILIDADES DEL SOCIO (23-nov-2026, invariante 143): su
   * etiqueta «Utilidades del socio (Nombre)» para «cómo se cobró» (su
   * `metodo_cobro` es `OTRO`). La pone `leerCobrosDelLibro`.
   */
  etiqueta_utilidades?: string | null;
}

/** Columnas de `cobro_vuelo` que lee el libro (el dinero de cada parcialidad). */
const COBRO_LIBRO_COLS =
  'vuelo_id, monto, moneda, tc_usd_mxn, metodo_cobro, fecha_cobro, comision_banco_monto, comision_banco_pct, cuenta_destino, registrado_por';

/**
 * Nombre de quien REGISTRÓ el cobro, en la MISMA consulta (6-oct-2026, API
 * 0.0.60): embed por la FK `cobro_vuelo_registrado_por_fkey`. `cobro_vuelo`
 * tiene otras dos FK a `usuario` (created_by, updated_by), de ahí el hint
 * `!registrado_por`. Alimenta `cobrado_con` de cada parcialidad.
 */
const COBRO_LIBRO_EMBED_REGISTRO = 'registro:usuario!registrado_por(nombre)';

/** Resultado de la lectura de cobros del libro (forma de PostgREST). */
interface LecturaCobrosLibro {
  data: unknown[] | null;
  error: { message: string } | null;
}

interface GastoRow {
  id?: string;
  vuelo_id: string | null;
  /** Tramo del gasto (pre-provisión de pistas): su avión manda. */
  escala_id: string | null;
  /** Avión del gasto (herencia: null = el del vuelo). */
  aeronave_id: string | null;
  /** Salida de inventario ligada (puente bodega→gastos): con valor, el
   *  gasto va a la hoja "refacciones" (29-ago), no a "Gastos Indirectos". */
  inventario_movimiento_id?: string | null;
  categoria: string;
  monto: string | number | null;
  propina: string | number | null;
  moneda: string | null;
  tc_gasto: string | number | null;
  litros: string | number | null;
  fecha_gasto: string | null;
  /** Alta del gasto: desempate «el más antiguo» del pago al operador
   *  externo (invariante 88); solo lo trae la lectura por vuelo. */
  created_at?: string | null;
  notas: string | null;
  /** Aeropuerto/lugar del gasto (IATA o texto libre): nota "Op CUN $x". */
  lugar?: string | null;
  medio_pago: string | null;
  /** Últimos 4 dígitos de la tarjeta corporativa (solo con
   *  `medio_pago = 'TARJETA_CORP'`, CHECK de BD): columna PAGO de la hoja
   *  "combustible" — conciliación contra el estado de cuenta. */
  tarjeta_terminacion?: string | null;
  proveedor: { nombre?: string } | { nombre?: string }[] | null;
  /** Lectura IA de la factura: conceptos para separar el TUA embebido. */
  valor_ia_extraido: {
    conceptos?: Array<{ concepto: string; monto: number }>;
    /** TUA CON IVA leída aparte por la IA (13-oct-2026). */
    tua_monto?: number | null;
  } | null;
  /**
   * TUA (IVA incluido) que fijó la OFICINA (13-oct-2026, migración
   * 20261013000008): manda sobre la lectura (`partesDeGasto`). Solo la trae
   * la consulta de gastos de vuelos, detrás de la sonda.
   */
  tua_incluida?: string | number | null;
  /**
   * PAGO DE AFAC que paga VuelaTour (16-oct-2026, invariante 90; solo
   * PERMISO, trigger de la BD): no resta en el avión. Solo lo traen las
   * lecturas de gastos de vuelos y del avión sin vuelo y la de «otros
   * gastos», detrás de la sonda `afacRealDisponible`.
   */
  es_pago_afac?: boolean | null;
  /**
   * ES EL PAGO AL OPERADOR EXTERNO (27-oct-2026, invariante 110; solo con
   * vuelo externo, trigger de la BD): el costo cotizado del operador no se
   * suma además. Solo lo trae la lectura de gastos de vuelos.
   */
  es_pago_operador_externo?: boolean | null;
  /** Clon parcial del reparto manual (gasto_reparto). */
  es_reparto_parcial?: boolean;
  /**
   * Remanente del reparto manual en «otros gastos» del general
   * (`gastosEmpresaYSueltos`, 13-oct-2026, invariante 72): solo marca la
   * fila (`gasto_parte: 'remanente'`); el monto ya es el remanente.
   */
  es_remanente_reparto?: boolean;
  /**
   * Referencia que `buildHoja` AGREGA al detalle de la fila (11-sep-2026):
   * un gasto de categoría de empresa con vuelo vive en la hoja "otros
   * gastos" del general y ahí el vuelo se cita como "· vuelo #123" — el
   * folio es traza, no dinero del avión. Solo presentación.
   */
  referencia_detalle?: string | null;
  /**
   * Solo en la consulta de COMBUSTIBLE del mes (fuente única `avionDelGasto`,
   * verificación 28-ago): avión crudo del tramo y del vuelo embebidos, para
   * resolver cargas de vuelos FUERA del periodo del libro sin otra consulta.
   */
  escala?:
    | { aeronave_id?: string | null }
    | { aeronave_id?: string | null }[]
    | null;
  vuelo?:
    | { aeronave_id?: string | null; es_externo?: boolean | null }
    | { aeronave_id?: string | null; es_externo?: boolean | null }[]
    | null;
}

/** Etiqueta legible de la fuente del TC oficial (para celdas y avisos). */
function fuenteTcLegible(fuente: string | null | undefined): string {
  switch (fuente) {
    case 'OPEN_ER_API':
      return 'open.er-api';
    case 'ECB_FRANKFURTER':
      return 'BCE (frankfurter)';
    case 'BANXICO_FIX':
      return 'Banxico FIX (histórico)';
    default:
      return fuente ? String(fuente) : 'referencia';
  }
}

interface SocioRow {
  socio_id: string;
  porcentaje: string | number;
  vigente_desde: string;
  vigente_hasta: string | null;
  /**
   * RESERVA DE OVERHAUL POR SOCIO (20-oct-2026, invariante 99, migración
   * `20261020000005`): true = su parte de la reserva se le descuenta.
   */
  descontar_reserva_overhaul?: boolean | null;
  usuario:
    | { nombre?: string; es_empresa?: boolean | null }
    | { nombre?: string; es_empresa?: boolean | null }[]
    | null;
}

/**
 * T.C. con que cada fila de «otros movimientos» regresa a USD (bloque
 * «VUELATOUR (empresa)» del general, 6-oct-2026), alineado por índice con
 * `filas` y `filas_sueltas` de la pestaña. Uso interno: no viaja a
 * pyservices.
 */
interface TcFilasOtrosMovimientos {
  filas: Array<number | null>;
  sueltas: Array<number | null>;
  /**
   * Parte de VuelaTour AÚN POR COBRAR del vuelo de cada fila (USD), alineada
   * con `filas` (revisión 6-oct-2026; informativa, no se resta).
   */
  porCobrarVtUsd: number[];
}

/** Número finito o null (null se PROPAGA: nunca un 0 falso). */
function num(v: unknown): number | null {
  if (v == null) return null;
  const x = Number(v);
  return Number.isFinite(x) ? x : null;
}

/** Número positivo o null (para TCs y divisores). */
function pos(v: unknown): number | null {
  const x = num(v);
  return x != null && x > 0 ? x : null;
}

function round2(x: number): number {
  return Math.round(x * 100) / 100;
}

function r2(x: number | null): number | null {
  return x == null ? null : round2(x);
}

/** Σ de las entregas de UN socio que cuentan en el balance de un avión. */
interface EntregasDeSocio {
  /** Σ `monto_mxn` (lo que cada entrega descuenta del saldo, en pesos). */
  mxn: number;
  /** Σ `monto_usd` (informativo). */
  usd: number;
  /** Conteo de entregas. */
  n: number;
}

/**
 * El FILTRO único de «esta entrega cuenta en el balance de este avión y
 * periodo» (viva, de ESE avión y con mes acreditado en los meses del
 * periodo). Lo comparten `entregasPorSocioDelAvion` y
 * `vuelosUtilidadesDelAvion`: lo segundo es un subconjunto de lo primero.
 */
export function entregasQueCuentanEnAvion(
  entregas: ReadonlyArray<RepartoPagoRow>,
  aircraftId: string,
  desde: string,
  hasta: string,
): RepartoPagoRow[] {
  const meses = new Set(mesesEntre(desde.slice(0, 7), hasta.slice(0, 7)));
  return entregas.filter(
    (r) =>
      r.deleted_at == null &&
      r.aeronave_id === aircraftId &&
      meses.has(mesAcreditadoDeEntrega(r)),
  );
}

/** Un vuelo pagado con utilidades, en el detalle del balance. */
export interface VueloUtilidadesDelAvion {
  socio_id: string;
  folio: number | null;
  fecha: string | null;
  matricula: string | null;
  cliente: string | null;
  monto_mxn: number;
}

/**
 * VUELOS PAGADOS CON UTILIDADES que cuentan en el balance de un avión
 * (23-nov-2026, invariante 143): de las entregas que YA cuentan
 * (`entregasQueCuentanEnAvion`), las que son el pago de un vuelo (`vuelos`:
 * `entrega_id → vuelo`, de `vuelosDeEntregas`). Por socio (Σ pesos, dólares
 * y conteo) y el detalle por vuelo, ordenado por fecha y folio. Subconjunto
 * de `entregasPorSocioDelAvion`: nada se suma dos veces.
 */
export function vuelosUtilidadesDelAvion(
  entregas: ReadonlyArray<RepartoPagoRow>,
  aircraftId: string,
  desde: string,
  hasta: string,
  vuelos: ReadonlyMap<string, VueloDeEntrega>,
): {
  porSocio: Map<string, EntregasDeSocio>;
  detalle: VueloUtilidadesDelAvion[];
} {
  const porSocio = new Map<string, EntregasDeSocio>();
  const detalle: VueloUtilidadesDelAvion[] = [];
  for (const r of entregasQueCuentanEnAvion(
    entregas,
    aircraftId,
    desde,
    hasta,
  )) {
    const v = vuelos.get(r.id);
    if (!v) continue;
    const p = aPagoSocio(r);
    const acc = porSocio.get(r.socio_id) ?? { mxn: 0, usd: 0, n: 0 };
    acc.mxn = round2(acc.mxn + p.monto_mxn);
    acc.usd = round2(acc.usd + p.monto_usd);
    acc.n += 1;
    porSocio.set(r.socio_id, acc);
    detalle.push({
      socio_id: r.socio_id,
      folio: v.folio,
      fecha: v.fecha,
      matricula: v.matricula,
      cliente: v.cliente,
      monto_mxn: p.monto_mxn,
    });
  }
  detalle.sort(
    (a, b) =>
      (a.fecha ?? '').localeCompare(b.fecha ?? '') ||
      (a.folio ?? 0) - (b.folio ?? 0),
  );
  return { porSocio, detalle };
}

/**
 * ENTREGAS QUE CUENTAN en el balance de un avión (21-oct-2026, invariante
 * 100), por socio: entregas VIVAS cuyo «corresponde a» es ESE avión y cuyo
 * mes acreditado (`periodo` ?? mes de `fecha_pago`, `mesAcreditadoDeEntrega`)
 * cae en los meses calendario del periodo — la MISMA regla de
 * `ProfitSharingService.avionDetalle`. Una entrega de otro avión, de otro
 * mes, sin avión o borrada NO cuenta. Pesos y dólares como los da
 * `aPagoSocio` (la fuente única de `monto_mxn`), a centavos.
 */
export function entregasPorSocioDelAvion(
  entregas: ReadonlyArray<RepartoPagoRow>,
  aircraftId: string,
  desde: string,
  hasta: string,
): Map<string, EntregasDeSocio> {
  const out = new Map<string, EntregasDeSocio>();
  for (const r of entregasQueCuentanEnAvion(
    entregas,
    aircraftId,
    desde,
    hasta,
  )) {
    const p = aPagoSocio(r);
    const acc = out.get(r.socio_id) ?? { mxn: 0, usd: 0, n: 0 };
    acc.mxn = round2(acc.mxn + p.monto_mxn);
    acc.usd = round2(acc.usd + p.monto_usd);
    acc.n += 1;
    out.set(r.socio_id, acc);
  }
  return out;
}

/** "$1,234.00 MXN + $56.00 USD" — resumen por moneda para los avisos. */
function resumenMontosPorMoneda(
  filas: Array<{ monto?: unknown; moneda?: unknown }>,
): string {
  const porMoneda = new Map<string, number>();
  for (const g of filas) {
    const m = typeof g.moneda === 'string' && g.moneda ? g.moneda : 'MXN';
    porMoneda.set(m, (porMoneda.get(m) ?? 0) + (num(g.monto) ?? 0));
  }
  return [...porMoneda.entries()]
    .map(
      ([m, t]) =>
        `$${round2(t).toLocaleString('es-MX', {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })} ${m}`,
    )
    .join(' + ');
}

/** Día Cancún (YYYY-MM-DD) de un timestamptz. */
function diaCancun(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Cancun',
  }).format(d);
}

/**
 * % de IVA REAL de la cotización como fracción (0.16): snapshot v1.3 →
 * columna iva_pct → 0.16 por default. Un valor en puntos (16) se normaliza.
 */
function ivaPctDe(v: VueloRow): number {
  const snap = v.calculo_snapshot as {
    iva?: { porcentaje?: unknown } | null;
  } | null;
  const raw = pos(snap?.iva?.porcentaje) ?? pos(v.iva_pct) ?? 0.16;
  return raw > 1 ? raw / 100 : raw;
}

/**
 * Quién cobra la comisión del vendedor (regla A): columna del vuelo; respaldo,
 * la meta del snapshot. Lo leen la línea de comisión de «otros movimientos»
 * y la nota de COMISIONES de la hoja de vuelos (6-oct-2026): el MISMO nombre
 * en las dos.
 */
function nombreVendedorDeVuelo(v: {
  comision_vendedor_nombre?: unknown;
  calculo_snapshot?: unknown;
}): string | null {
  const snapshot = v.calculo_snapshot as {
    meta?: { comision_vendedor_nombre?: unknown } | null;
  } | null;
  return (
    (typeof v.comision_vendedor_nombre === 'string' &&
      v.comision_vendedor_nombre.trim()) ||
    (typeof snapshot?.meta?.comision_vendedor_nombre === 'string' &&
      snapshot.meta.comision_vendedor_nombre.trim()) ||
    null
  );
}

/**
 * Lo que UN avión absorbió de las comisiones de UN vuelo (6-oct-2026, API
 * 0.0.65): sale TAL CUAL de las filas de los libros (`comision_banco_avion_mxn`
 * / `comision_vendedor_real_mxn` / `comision_vendedor_real_pagos`) hacia
 * «otros movimientos» del general — nadie lo recalcula ahí. Uso interno: no
 * viaja a pyservices.
 */
interface ComisionAvionDeVuelo {
  matricula: string;
  banco_mxn: number;
  /**
   * Parte de ESTE avión de los pagos «Comisión del vendedor (avión)» que
   * absorbió (MXN; invariante 61). La «(VuelaTour)» nunca entra aquí.
   */
  vendedor_mxn: number;
  /**
   * ¿Este avión absorbió los pagos «(avión)» del vuelo?
   * (`comision_vendedor_real_pagos > 0`). La señal es ESTA y no
   * `vendedor_mxn > 0`: un avión sin pesos (gasto USD sin tc_gasto y vuelo
   * sin K) lo absorbe en USD en su reparto y aquí trae 0 — sin la señal la
   * pestaña lo egresaría otra vez.
   */
  vendedor_absorbido: boolean;
}

/**
 * Partes de los aviones por vuelo (`vuelo_id` → una por avión cuya fila
 * lleva COMISIONES: en la vigencia o, antes de ella, si absorbe un pago
 * «(avión)»). Con ellas «otros movimientos» deja a VuelaTour solo su parte
 * de la comisión bancaria y, desde el 0.0.74 (13-oct-2026, invariante 61),
 * muestra con egreso $0.00 «a cargo del avión …» los pagos «Comisión del
 * vendedor (avión)» que ya cargan los aviones en su columna COMISIONES (la
 * «(VuelaTour)» de las dos categorías egresa aparte, en la misma fila:
 * `egresoPagoVendedorDeVuelo`). Sin pago capturado la fila no lleva egreso
 * del vendedor (invariante 58).
 */
interface ComisionesAvionOtrosMovimientos {
  porVuelo: Map<string, ComisionAvionDeVuelo[]>;
}

/**
 * Balance mensual POR AVIÓN: réplica sistematizada del Excel de control del
 * equipo ("Balance N990GG"). El API calcula TODO el dinero (fórmulas del
 * contrato, verificadas contra el libro original); pyservices solo pinta el
 * XLSX y el panel solo lo descarga.
 *
 * Reglas sagradas que respeta:
 *  - Cortes de periodo en hora Cancún (T00:00:00-05:00 / T23:59:59-05:00).
 *  - Horas de vuelo DERIVADAS de tacómetros (taco_llegada − taco_salida).
 *  - null se propaga (celda vacía): un monto sin TC JAMÁS se suma crudo ni se
 *    vuelve 0 en silencio — se lista en la hoja "pendientes de captura".
 *
 * **LA CATEGORÍA DE EMPRESA MANDA SOBRE EL VUELO (cliente, 11-sep-2026).**
 * `CAT_EMPRESA` = {OTRO, NOMINA, GASOLINA, FIJO, VISITA}: SIEMPRE a la hoja
 * "otros gastos" del Balance general VuelaTour (`gastosEmpresaYSueltos`,
 * eje `fecha_gasto`), aunque el gasto traiga vuelo o aeronave. NO restan en
 * la fila del vuelo (OTROS de la fila quedó en solo FBO), ni en "Gastos
 * Indirectos"/"otros gastos" del libro del avión, ni en la cascada de
 * `utilidad_despues_usd`; el vuelo se cita como referencia ("· vuelo #123").
 * Sobreviven intactas: `PERSONAL_DUENO` fuera del dinero de la empresa,
 * `GAS` en la hoja "combustible", y el REPARTO MANUAL que sigue GANANDO
 * (parciales a los aviones + remanente a la empresa). **Excepción NÓMINA
 * (16-oct-2026, API 0.0.90, invariante 91)**: SIN reparto ya no va a «otros
 * gastos» (no entra a ningún libro; aviso «Nómina sin repartir» en el
 * consolidado del general); repartida, igual que siempre.
 *
 * Columna **PAGO** (11-sep-2026): cada fila de hoja ledger viaja con la
 * forma de pago (`etiquetaMedioPago`, espejo del panel) para conciliar las
 * cargas de combustible contra el estado de cuenta del banco.
 *
 * **OTROS INGRESOS DEL AVIÓN (13-oct-2026, API 0.0.75, invariante 67).** Un
 * ingreso de RESULTADO registrado en Ingresos con `aeronave_id` cuenta UNA
 * vez, en el mes de su `fecha`, para ESE avión: hoja «Otros ingresos» de su
 * libro (`otros_ingresos_avion`, siempre presente) y la línea «(+) OTROS
 * INGRESOS USD» que SUMA en la cascada (`balance.otros_ingresos_avion_usd`)
 * — y de ahí la utilidad cobrada y los socios. Ya no está en «otros
 * movimientos» ni en el bloque VUELATOUR (empresa). El general los lee UNA
 * vez (`partirIngresosPorAvion`) y pinta además la hoja consolidada «otros
 * ingresos aviones» (solo con filas).
 */
@Injectable()
export class AircraftBalanceService {
  private readonly logger = new Logger(AircraftBalanceService.name);

  constructor(
    private readonly supabase: SupabaseService,
    private readonly pyservices: PyservicesService,
    private readonly aircraft: AircraftService,
    private readonly tipoCambio: TipoCambioService,
    private readonly inventory: InventoryService,
    // Vigencia de las comisiones a cargo del avión (6-oct-2026, API 0.0.65).
    // Opcional SOLO para los specs que arman el servicio a mano (sin ella
    // rige el default en código); en la app la inyecta Nest.
    private readonly configuracion?: ConfiguracionService,
  ) {}

  /**
   * Primer día (Cancún, por `fecha_vuelo`) de las COMISIONES A CARGO DEL
   * AVIÓN (6-oct-2026, API 0.0.65): `comisiones_al_avion_desde` de la
   * configuración (caché de 60 s, best-effort: con la BD caída, el último
   * valor leído o el default) o `COMISIONES_AL_AVION_DESDE_DEFAULT`.
   */
  private async vigenciaComisiones(): Promise<string> {
    if (!this.configuracion) return COMISIONES_AL_AVION_DESDE_DEFAULT;
    return this.configuracion.fecha(
      CONFIG_COMISIONES_AL_AVION_DESDE,
      COMISIONES_AL_AVION_DESDE_DEFAULT,
    );
  }

  /**
   * Periodo validado + payload del libro INDIVIDUAL. UNA sola armadura que
   * comparten el .xlsx y la vista en pantalla (12-oct-2026): la pantalla y
   * el Excel no pueden divergir ni en un número.
   */
  private async payloadAvion(
    aircraftId: string,
    desde?: string,
    hasta?: string,
  ): Promise<{ payload: BalanceAvionPayload; desde: string; hasta: string }> {
    const def = this.mesCorrienteCancun();
    const dPedido = desde ?? def.desde;
    const h = hasta ?? def.hasta;
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(dPedido) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(h)
    ) {
      throw new BadRequestException('desde/hasta deben ser YYYY-MM-DD');
    }
    if (dPedido > h) {
      throw new BadRequestException('desde no puede ser posterior a hasta');
    }
    // INICIO OFICIAL (16-oct-2026, invariante 86, forma R): periodo subido
    // en consultas, hojas y nombre; uno anterior ⇒ 400. La siembra de la
    // cadena de tacómetros (`ultimaLlegadaAntesDe`) lee ANTES del `desde`
    // subido SIN piso: no se toca.
    const { desde: d } = exigirPeriodoDesdeInicio(
      dPedido,
      h,
      await inicioOficialDe(this.configuracion),
    );
    const payload = await this.buildPayload(aircraftId, d, h);
    // Avisos de FLOTA también en el libro individual (verificación 26-ago):
    // una carga de combustible SIN avión podría ser de ESTE avión y aquí
    // resta cero veces sin señal — quien cierra con un solo libro debe verlo.
    payload.pendientes.unshift(...(await this.pendienteGasSinAvion(d, h)));
    return { payload, desde: d, hasta: h };
  }

  async xlsx(
    aircraftId: string,
    desde?: string,
    hasta?: string,
  ): Promise<{
    buffer: Buffer;
    matricula: string;
    desde: string;
    hasta: string;
  }> {
    const {
      payload,
      desde: d,
      hasta: h,
    } = await this.payloadAvion(aircraftId, desde, hasta);
    const buffer = await this.pyservices.generateBalanceAvionXlsx(payload);
    return { buffer, matricula: payload.matricula, desde: d, hasta: h };
  }

  /** El MISMO libro individual, como JSON para la vista en pantalla (12-oct-2026). */
  async libro(
    aircraftId: string,
    desde?: string,
    hasta?: string,
  ): Promise<{
    libro: LibroVista;
    matricula: string;
    desde: string;
    hasta: string;
  }> {
    const {
      payload,
      desde: d,
      hasta: h,
    } = await this.payloadAvion(aircraftId, desde, hasta);
    // Solo la VISTA EN PANTALLA pide los vínculos gasto → celda (13-oct-2026,
    // invariante 72): el .xlsx (`xlsx()`) manda el payload de siempre.
    const libro = await this.pyservices.generateBalanceAvionLibro({
      ...payload,
      vinculos_gasto: true,
    });
    return { libro, matricula: payload.matricula, desde: d, hasta: h };
  }

  /**
   * Balance GENERAL de la flota — "Balance general VuelaTour" desde el
   * 2-sep-2026 (regla 18-ago, consolidado): hoja RESUMEN
   * al frente (una fila por avión = los TOTALES de su libro + fila TOTALES
   * de flota) y UN solo juego de hojas con los datos de TODOS los aviones
   * JUNTOS — reporte horas, otros movimientos (ingreso de VuelaTour:
   * TUAS/extras/pernocta cobrados vs pagados, regla 28-ago), cobranza,
   * otros gastos (gastos de EMPRESA sin vuelo ni avión — 29-ago;
   * 1-sep-2026: antes "gastos VuelaTour"), repartidos a aviones
   * (administrativos repartidos a mano — alimentada por `otros_gastos` de
   * cada avión; 1-sep-2026: antes "otros gastos" — los
   * renombres son SOLO del renderer del general, los campos del payload
   * no cambian), inventario (tiendita, 30-ago: resumen por ítem del
   * periodo + detalle de salidas con su costo vs venta al avión;
   * sustituye a la antigua hoja refacciones del general), balance
   * (bloques por avión) y pendientes. Desde el 29-ago el RENDERER del
   * general ya no pinta las hojas combustible / Gastos Indirectos /
   * permisos (viven en el libro INDIVIDUAL de cada avión; desde el
   * 2-sep-2026 el individual pinta `gastos_indirectos` + `otros_gastos`
   * JUNTOS en su única pestaña "Gastos Indirectos" — fusión de
   * presentación en pyservices, el payload no cambia); el API las
   * sigue calculando TODAS — restan igual en la cascada de la hoja
   * "balance" (cada lista UNA vez). Mismo motor y números que el individual; cero
   * cálculos paralelos. Vuelos multi-avión no se duplican en la suma:
   * horas/costos van al avión de cada tramo y la VENTA DEL AVIÓN se
   * reparte entre los aviones en partes iguales por tramo vendido (regla B
   * 28-ago, participacionPorAeronave: Σ partes == venta exacta); la parte
   * de VuelaTour (TUAs/extras/pernocta/comisión del vendedor) se informa
   * una sola vez, en la fila del avión que reporta (`avionQueReporta`: el
   * principal si participa; si no, el primer participante). El RESUMEN
   * cuenta VUELOS distintos en TOTALES (una fila por libro no es un vuelo
   * más), y Σ venta sigue siendo Σ de libros.
   *
   * Libro EXTERNOS (regla del cliente, 28-ago tarde): los vuelos cubiertos
   * por un operador ajeno SIN avión de referencia (es_externo, aeronave_id
   * null) son "un vuelo más" del general — mismo row-loop de buildPayload
   * en modo externos (avión pseudo 'EXTERNOS'): entran a la hoja maestra,
   * al RESUMEN (fila EXTERNOS) y a cobranza, con el costo del operador en
   * OPERACIONES. No generan bloque en la hoja "balance" (no tienen socios)
   * y sus TUAs/extras siguen la regla de todos en "Otros movimientos".
   *
   * `modo` (6-oct-2026, API 0.0.64): «Balance mensual» (`mensual`, default:
   * el libro de siempre) o «Balance general» (`general`: la hoja de vuelos
   * resumida a costo total y costo por hora). Viaja TAL CUAL como
   * `variante` y es lo ÚNICO que cambia entre los dos: el payload se arma
   * igual, sin un número distinto (spec). Se valida ANTES de leer nada.
   *
   * OTROS INGRESOS ASIGNADOS A UN AVIÓN (13-oct-2026, API 0.0.75, invariante
   * 67): UNA lectura de `ingreso` para todo el general, partida su avión XOR
   * VuelaTour. Los del avión SUMAN en la cascada de su bloque de «balance»
   * («(+) OTROS INGRESOS USD») y salen en la hoja consolidada «otros
   * ingresos aviones» (solo con filas); los de VuelaTour siguen en las
   * sueltas de «otros movimientos». Un avión con solo un ingreso también
   * entra al general.
   */
  async xlsxGeneral(
    desde?: string,
    hasta?: string,
    modo: ModoBalanceGeneral = MODO_BALANCE_GENERAL_DEFAULT,
  ): Promise<{
    buffer: Buffer;
    desde: string;
    hasta: string;
    modo: ModoBalanceGeneral;
  }> {
    const {
      payload,
      desde: d,
      hasta: h,
    } = await this.payloadGeneral(desde, hasta, modo);
    const buffer = await this.pyservices.generateBalanceGeneralXlsx(payload);
    return { buffer, desde: d, hasta: h, modo };
  }

  /** El MISMO libro de flota, como JSON para la vista en pantalla (12-oct-2026). */
  async libroGeneral(
    desde?: string,
    hasta?: string,
    modo: ModoBalanceGeneral = MODO_BALANCE_GENERAL_DEFAULT,
  ): Promise<{
    libro: LibroVista;
    desde: string;
    hasta: string;
    modo: ModoBalanceGeneral;
  }> {
    const {
      payload,
      desde: d,
      hasta: h,
    } = await this.payloadGeneral(desde, hasta, modo);
    // Solo la vista en pantalla (invariante 72); el .xlsx no cambia.
    const libro = await this.pyservices.generateBalanceGeneralLibro({
      ...payload,
      vinculos_gasto: true,
    });
    return { libro, desde: d, hasta: h, modo };
  }

  /**
   * Periodo y modo validados + payload del libro de flota. UNA sola armadura
   * que comparten el .xlsx y la vista en pantalla (12-oct-2026): mismos
   * números, siempre. El modo inválido es 400 ANTES de leer la BD.
   */
  private async payloadGeneral(
    desde?: string,
    hasta?: string,
    modo: ModoBalanceGeneral = MODO_BALANCE_GENERAL_DEFAULT,
  ): Promise<{
    payload: BalanceGeneralPayload;
    desde: string;
    hasta: string;
    modo: ModoBalanceGeneral;
  }> {
    if (!esModoBalanceGeneral(modo)) {
      throw new BadRequestException(MENSAJE_MODO_BALANCE_INVALIDO);
    }
    const def = this.mesCorrienteCancun();
    const dPedido = desde ?? def.desde;
    const h = hasta ?? def.hasta;
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(dPedido) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(h)
    ) {
      throw new BadRequestException('desde/hasta deben ser YYYY-MM-DD');
    }
    if (dPedido > h) {
      throw new BadRequestException('desde no puede ser posterior a hasta');
    }
    // INICIO OFICIAL (16-oct-2026, invariante 86, forma R): periodo subido
    // en consultas, hojas y nombre; uno anterior ⇒ 400. La siembra de la
    // cadena de tacómetros (`ultimaLlegadaAntesDe`) lee ANTES del `desde`
    // subido SIN piso: no se toca.
    const { desde: d } = exigirPeriodoDesdeInicio(
      dPedido,
      h,
      await inicioOficialDe(this.configuracion),
    );
    // Comisiones a cargo del avión (6-oct-2026, API 0.0.65): UNA lectura de
    // la vigencia para TODOS los libros y «otros movimientos» — un cambio de
    // la configuración a media descarga no parte el general en dos reglas.
    const vigenciaComisiones = await this.vigenciaComisiones();
    const { data: aviones, error } = await this.supabase.service
      .from('aeronave')
      .select('id, matricula, color_calendario')
      .order('matricula');
    if (error) throw new Error(error.message);
    // INGRESO ASIGNADO A UN AVIÓN (13-oct-2026, API 0.0.75, invariante 67):
    // UNA sola lectura de los ingresos de resultado del periodo, partida UNA
    // vez (su avión XOR VuelaTour) para TODOS los libros y «otros
    // movimientos»: cada ingreso cae en exactamente un lugar del general.
    const ingresosPartidos = partirIngresosPorAvion(
      await leerIngresosDeResultado(this.supabase.service, d, h),
    );
    // ENTREGAS A SOCIOS (21-oct-2026, invariante 100): UNA lectura de las
    // entregas vivas para TODOS los bloques de avión del general (cada
    // libro filtra las suyas). `null` = cuenta corriente no disponible.
    const entregasSocios = await this.entregasSociosVivas();

    // `libros` = TODO lo que consolida el general (aviones + EXTERNOS):
    // hoja maestra, cobranza, hojas de gastos, totales de flota.
    // `librosAviones` = solo aviones reales: bloques de la hoja "balance"
    // (los socios son POR avión; EXTERNOS no tiene y no genera bloque).
    const libros: BalanceAvionPayload[] = [];
    const librosAviones: BalanceAvionPayload[] = [];
    const resumen: BalanceGeneralResumenFilaPayload[] = [];
    const acc = {
      vuelos: 0,
      horas: 0,
      horasCobradas: 0,
      venta: 0,
      costo: 0,
      combustible: 0,
      comisiones: 0,
      ganancia: 0,
      cobrado: 0,
      porCobrar: 0,
      pendientes: 0,
    };
    // UN memo de TC oficial por día para TODOS los libros y la pestaña
    // "Otros movimientos" (latencia, 28-ago): un mismo día se consulta una
    // sola vez al TC oficial de referencia (open.er-api / BCE) en todo el
    // general. Cero cambio numérico. Guarda el DETALLE (tc + fuente + día
    // del dato) para que cada fila diga de dónde salió su K.
    const memoTc = new Map<string, Promise<TipoCambioDetalle | null>>();
    // UN memo de la etiqueta «FACTURA VUELATOUR» por vuelo (30-sep-2026)
    // para todos los libros y «Otros movimientos»: un vuelo multi-avión (una
    // fila por libro) y la pestaña leen la MISMA promesa — cada vuelo se
    // consulta una sola vez en todo el general, nunca N+1.
    const memoFactura = new Map<string, Promise<string | null>>();
    // Vuelos DISTINTOS de la flota (verificación 28-ago): un vuelo
    // multi-avión es una fila en CADA libro (cada avión lo voló y lleva su
    // parte de la venta), así que Σ de la columna VUELOS del RESUMEN puede
    // superar este conteo — la fila TOTALES cuenta vuelos, no filas.
    const vuelosFlota = new Set<string>();
    // Libros sin actividad en el periodo: fuera (ruido en el general).
    // "Actividad" incluye el dinero de las HOJAS (verificación 26-ago:
    // XB-ANU sin vuelos pero con gas y otros gastos quedaba FUERA del
    // general y sus pesos restaban CERO veces — el dinero jamás
    // desaparece en silencio). Filas sin monto MXN (USD sin TC) también
    // cuentan como actividad: hay algo que resolver.
    const hojaConDinero = (hoja: {
      filas: Array<{ monto_mxn: number | null }>;
      total_mxn: number;
    }) => hoja.total_mxn !== 0 || hoja.filas.some((f) => f.monto_mxn == null);
    // Un avión sin vuelos ni gastos pero con un ingreso asignado (13-oct-2026,
    // invariante 67) también entra: su reembolso suma en SU bloque.
    const tieneActividad = (p: BalanceAvionPayload): boolean => {
      const t = p.totales;
      return (
        p.vuelos.length > 0 ||
        t.costo_total_mxn !== 0 ||
        (t.total_mxn ?? 0) !== 0 ||
        hojaConDinero(p.combustible ?? { filas: [], total_mxn: 0 }) ||
        hojaConDinero(p.gastos_indirectos) ||
        hojaConDinero(p.otros_gastos) ||
        hojaConDinero(p.permisos) ||
        (p.otros_ingresos_avion?.filas.length ?? 0) > 0
      );
    };
    // UNA sola aritmética de RESUMEN para todos los libros (aviones y
    // EXTERNOS): fila = los TOTALES del libro, acumulados en `acc`.
    const registrar = (
      p: BalanceAvionPayload,
      color: string | null,
      esAvion: boolean,
    ) => {
      if (!tieneActividad(p)) return;
      const t = p.totales;
      // Color del avión (leyenda + filas teñidas — como la tabla "Color
      // calendario" del equipo; editable en el apartado del avión). El
      // libro EXTERNOS no tiene color: pyservices pinta sus filas en gris.
      p.avion_color = color;
      libros.push(p);
      if (esAvion) librosAviones.push(p);
      // "Gasto de combustible" del mes: columna propia en el RESUMEN.
      // Identidad IMPRESA en la leyenda del Excel: VENTA − COSTO −
      // COMBUSTIBLE = GANANCIA. Regla A (28-ago tarde): la comisión del
      // vendedor ya NO es costo del avión (es ingreso de VuelaTour con su
      // pago apareado en "Otros movimientos"), así que comisiones_mxn queda
      // en 0 — el campo se conserva por compatibilidad de shape con
      // pyservices. Filas COMPARTIDO ahora llevan su parte de la venta
      // (regla B) y su ganancia entra al cruce como cualquier fila; solo una
      // compartida SIN participación (tramos cancelados) tiene ganancia null.
      const combustibleMxn = p.combustible?.total_mxn ?? 0;
      const gananciaMxn =
        t.ganancia_mxn != null ? round2(t.ganancia_mxn - combustibleMxn) : null;
      // COMISIONES (6-oct-2026, API 0.0.65): las que el avión absorbe desde
      // `comisiones_al_avion_desde` — su ganancia YA viene después de ellas
      // (VENTA − COSTO − COMBUSTIBLE − COMISIONES = GANANCIA). Sin vuelos
      // en la vigencia, el `comision_vendedor_mxn` de siempre (0).
      const comisionesMxn = t.comisiones_mxn ?? t.comision_vendedor_mxn;
      resumen.push({
        matricula: p.matricula,
        color: p.avion_color,
        // CIERRE DE MES (invariante 89): una fila SOMBRA (horas del mes de
        // origen, sin dinero) no es un vuelo del mes; cuenta donde vive su
        // dinero (sin la migración no hay sombras: el conteo de siempre).
        vuelos: p.vuelos.filter((f) => f.fila_sombra !== true).length,
        horas: t.tiempo_vuelo,
        horas_cobradas: t.horas_cobradas,
        venta_mxn: t.total_mxn,
        costo_mxn: t.costo_total_mxn,
        combustible_mxn: combustibleMxn,
        comisiones_mxn: comisionesMxn,
        ganancia_mxn: gananciaMxn,
        cobrado_mxn: t.cobrado_mxn,
        por_cobrar_mxn: t.por_cobrar_mxn,
        pendientes: p.pendientes.length,
      });
      // Dedupe por vuelo (regla B): la venta sí se suma libro a libro (cada
      // uno lleva SU parte, Σ == venta del vuelo), pero el vuelo es uno.
      for (const f of p.vuelos) {
        if (f.fila_sombra === true) continue;
        vuelosFlota.add(f.vuelo_id ?? f.clave);
      }
      acc.vuelos = vuelosFlota.size;
      acc.horas += t.tiempo_vuelo ?? 0;
      acc.horasCobradas += t.horas_cobradas ?? 0;
      acc.venta += t.total_mxn ?? 0;
      acc.costo += t.costo_total_mxn ?? 0;
      acc.combustible += combustibleMxn;
      acc.comisiones += comisionesMxn ?? 0;
      acc.ganancia += gananciaMxn ?? 0;
      acc.cobrado += t.cobrado_mxn ?? 0;
      acc.porCobrar += t.por_cobrar_mxn ?? 0;
      acc.pendientes += p.pendientes.length;
    };
    // AFAC POR VUELO (16-oct-2026, invariante 90): los gastos marcados «Pago
    // de AFAC» de CADA libro construido se juntan ANTES de `registrar` — un
    // avión cuyo único dinero del mes es un permiso marcado ya no tiene
    // actividad (salió de su hoja «permisos») y su pago no puede perderse de
    // la comparación del mes. Cada pago, en el libro/mes en que vivía sin la
    // marca y con la conversión de su hoja (un gasto, una vez, un mes).
    const pagosAfacLibros: BalanceAfacPagoPayload[] = [];
    const juntarPagosAfac = (p: BalanceAvionPayload): BalanceAvionPayload => {
      for (const f of p.pagos_afac?.filas ?? []) {
        pagosAfacLibros.push({
          gasto_id: f.gasto_id ?? null,
          fecha: f.fecha,
          detalle: `${f.detalle} · ${p.matricula}`,
          matricula: p.matricula,
          monto_mxn: f.monto_mxn,
          moneda_original: f.moneda_original,
          monto_original: f.monto_original,
        });
      }
      return p;
    };
    for (const a of aviones ?? []) {
      registrar(
        juntarPagosAfac(
          await this.buildPayload(
            a.id as string,
            d,
            h,
            memoTc,
            memoFactura,
            vigenciaComisiones,
            ingresosPartidos,
            entregasSocios,
          ),
        ),
        (a.color_calendario as string | null) ?? null,
        true,
      );
    }
    // Libro EXTERNOS (regla 28-ago, tarde): vuelos de operador ajeno SIN
    // avión de referencia, con el MISMO row-loop. Entra al consolidado
    // (maestra, cobranza, totales) y al RESUMEN como una fila más; no a los
    // bloques de "balance" (sin socios). Solo si tuvo actividad.
    const payloadExternos = juntarPagosAfac(
      await this.buildPayload(
        null,
        d,
        h,
        memoTc,
        memoFactura,
        vigenciaComisiones,
        ingresosPartidos,
        entregasSocios,
      ),
    );
    registrar(payloadExternos, null, false);
    // VUELOS CON AVIONES EXTERNOS en el bloque «VUELATOUR (empresa)»
    // (27-oct-2026, API 0.0.112, invariante 112): el libro EXTERNOS solo si
    // tuvo actividad (`registrar` lo dejó en `libros`); sin él, el bloque de
    // siempre. Sus números ya están calculados: el bloque solo los cita.
    const libroExternos = libros.includes(payloadExternos)
      ? payloadExternos
      : null;
    // Hoja "refacciones" del GENERAL (29-ago): cada fila se completa con el
    // costo de la salida de cardex ligada (el guardado en su fila) y la venta
    // al avión (el libro individual pinta la hoja sin esas columnas).
    // LA TIENDA LLEVA SU PROPIO BALANCE (10-dic-2026, invariante 153): el
    // general ya no enseña el costo ni la ganancia de la tienda; la hoja
    // muestra lo que cada avión PAGÓ (como el libro individual).
    if (!TIENDA_LLEVA_SU_BALANCE)
      await this.llenarCostoVentaRefacciones(libros);
    // Hoja "inventario" del GENERAL (tiendita, 30-ago): resumen POR ÍTEM del
    // periodo (fuente única de InventoryService). En el render del
    // general SUSTITUYE a la hoja "refacciones" (cuyo detalle de salidas pasa
    // a ser su bloque 2); `consolidado.refacciones` se sigue mandando: lo usa
    // ese bloque 2, la cascada de "balance" y el libro individual.
    // Desde el 10-dic-2026 (invariante 153) esa hoja vive en el balance de
    // la tienda: aquí no se lee el cardex (una lectura completa menos) y la
    // llave `inventario` no viaja (pyservices pinta «refacciones»).
    const inventarioTiendita = TIENDA_LLEVA_SU_BALANCE
      ? null
      : await this.inventory.resumenTiendita(d, h);
    // ===== CONSOLIDADO (regla del cliente, 18-ago): UN solo juego de hojas
    // con los datos de TODOS los aviones juntos. Cada fila viaja con el
    // color de su avión; las sumas son sumas de los totales por avión (los
    // dos campos de PROMEDIO son promedio simple de los no nulos — mismo
    // criterio que la nota al pie del libro individual).
    const sumT = (f: (t: BalanceAvionPayload['totales']) => number | null) =>
      round2(libros.reduce((s, p) => s + (f(p.totales) ?? 0), 0));
    // `soloConVuelos` (revisión 6-oct-2026): el T.C. promedio de la FLOTA es
    // el de los T.C. de costos de los VUELOS — un libro sin vuelos ahora
    // trae en `tc_promedio` el oficial de respaldo de sus hojas y NO entra
    // (antes valía null y tampoco entraba: el promedio es idéntico).
    const avgT = (
      f: (t: BalanceAvionPayload['totales']) => number | null,
      soloConVuelos = false,
    ) => {
      const vals = libros
        .filter((p) => !soloConVuelos || p.vuelos.length > 0)
        .map((p) => f(p.totales))
        .filter((x): x is number => x != null);
      return vals.length
        ? round2(vals.reduce((s, x) => s + x, 0) / vals.length)
        : null;
    };
    // TUA pagado de flota: null cuando la suma es 0 (celda vacía, no "$0").
    const tuaPagadoFlota = sumT((t) => t.tua_pagado_mxn ?? null);
    const extensionPagadaFlota = sumT((t) => t.extension_pagada_mxn ?? null);
    const totalesFlota: BalanceAvionPayload['totales'] = {
      horas_cobradas: sumT((t) => t.horas_cobradas),
      tiempo_vuelo: sumT((t) => t.tiempo_vuelo),
      total_mxn: sumT((t) => t.total_mxn),
      iva_mxn: sumT((t) => t.iva_mxn),
      subtotal_mxn: sumT((t) => t.subtotal_mxn),
      gas_mxn: sumT((t) => t.gas_mxn),
      gas_litros: sumT((t) => t.gas_litros),
      op_mxn: sumT((t) => t.op_mxn),
      piloto_mxn: sumT((t) => t.piloto_mxn),
      otros_mxn: sumT((t) => t.otros_mxn),
      permiso_afac_mxn: sumT((t) => t.permiso_afac_mxn),
      costo_total_mxn: sumT((t) => t.costo_total_mxn),
      remanente_mxn: sumT((t) => t.remanente_mxn),
      dif_iva_mxn: sumT((t) => t.dif_iva_mxn),
      comision_vendedor_mxn: sumT((t) => t.comision_vendedor_mxn),
      ganancia_mxn: sumT((t) => t.ganancia_mxn),
      ganancia_usd: sumT((t) => t.ganancia_usd),
      cobrado_mxn: sumT((t) => t.cobrado_mxn),
      por_cobrar_mxn: sumT((t) => t.por_cobrar_mxn),
      por_cobrar_usd: sumT((t) => t.por_cobrar_usd),
      tc_promedio: avgT((t) => t.tc_promedio, true),
      costo_hr_prom_usd: avgT((t) => t.costo_hr_prom_usd),
      otros_ingresos_usd: sumT((t) => t.otros_ingresos_usd),
      // Campos 28-ago (total del cliente, cobrado real, TUA nota, comisión
      // bancaria): sumas igual que el resto.
      cobrado_real_mxn: sumT((t) => t.cobrado_real_mxn ?? null),
      total_cotizacion_mxn: sumT((t) => t.total_cotizacion_mxn ?? null),
      tua_pagado_mxn: tuaPagadoFlota !== 0 ? tuaPagadoFlota : null,
      comision_banco_mxn: sumT((t) => t.comision_banco_mxn ?? null),
      // Extensión de horario pagada (1-oct-2026): solo con suma ≠ 0.
      ...(extensionPagadaFlota !== 0
        ? { extension_pagada_mxn: extensionPagadaFlota }
        : {}),
      // COMISIONES (6-oct-2026, API 0.0.65): Σ de los libros SOLO si alguno
      // las trae (sin vuelos en la vigencia, totales byte-idénticos). Desde
      // el 0.0.74 (invariante 61) la parte del vendedor es el pago REAL
      // (`comision_vendedor_real_mxn`); `comision_vendedor_prov_mxn` va en 0.
      ...(libros.some((p) => p.totales.comisiones_mxn !== undefined)
        ? {
            comisiones_mxn: sumT((t) => t.comisiones_mxn ?? null),
            comision_banco_avion_mxn: sumT(
              (t) => t.comision_banco_avion_mxn ?? null,
            ),
            comision_vendedor_prov_mxn: sumT(
              (t) => t.comision_vendedor_prov_mxn ?? null,
            ),
            comision_vendedor_real_mxn: sumT(
              (t) => t.comision_vendedor_real_mxn ?? null,
            ),
          }
        : {}),
    };
    const porFecha = (
      x: { fecha: string | null },
      y: { fecha: string | null },
    ) => String(x.fecha ?? '').localeCompare(String(y.fecha ?? ''));
    const hojaFlota = (
      pick: (
        p: BalanceAvionPayload,
      ) => BalanceAvionPayload['gastos_indirectos'],
    ): BalanceAvionPayload['gastos_indirectos'] => {
      const filas = libros
        .flatMap((p) =>
          pick(p).filas.map((f) => ({
            ...f,
            detalle: `${p.matricula} · ${f.detalle ?? ''}`,
            avion_color: p.avion_color ?? null,
            // Secciones por matrícula en la hoja "combustible" (28-ago).
            matricula: p.matricula,
          })),
        )
        .sort(porFecha);
      const totalMxn = round2(
        libros.reduce((s, p) => s + (pick(p).total_mxn ?? 0), 0),
      );
      const usd = round2(libros.reduce((s, p) => s + (pick(p).usd ?? 0), 0));
      const horas = totalesFlota.tiempo_vuelo;
      // La bandera `tc_por_fila` (invariante 59) NO se copia a propósito:
      // el general no pinta 'permisos'; `tc_aplicado` sí llega por el
      // spread de cada fila (útil para el T.C. por fila de los AFAC).
      return {
        filas,
        total_mxn: totalMxn,
        usd,
        usd_hr: horas > 0 && usd !== 0 ? round2(usd / horas) : null,
      };
    };
    // ===== Gastos de EMPRESA (29-ago): hoja "otros gastos" del general
    // (1-sep-2026: antes se llamaba "gastos VuelaTour"; solo cambió el
    // nombre de la hoja en el renderer — `gastos_empresa` sigue igual).
    // MISMA lectura que alimenta las filas sueltas de "Otros movimientos"
    // (gastosEmpresaYSueltos, fuente única — el dinero aparece UNA vez):
    // aquí los gastos de empresa como ledger; en "Otros movimientos" solo
    // quedan "gas sin avión" y "tuas sin vuelo". Egresos de VuelaTour:
    // FUERA de toda cascada por avión.
    const empresaYSueltos = await this.gastosEmpresaYSueltos(d, h);
    const pendientesEmpresa: string[] = [];
    const hojaGastosEmpresa = this.buildHoja(
      empresaYSueltos.empresa,
      totalesFlota.tc_promedio,
      // Sin horas: el gasto de empresa no es "por hora volada" de nadie.
      0,
      // Nombre con el que los pendientes citan la hoja en el GENERAL
      // (1-sep-2026: antes 'gastos VuelaTour').
      'otros gastos',
      pendientesEmpresa,
    );
    // Pestaña "Otros movimientos" (28-ago): conceptos cobrados vs pagados
    // por vuelo + dinero sin avión/sin vuelo. Solo en el GENERAL. Desde el
    // 29-ago sus filas sueltas ya NO llevan los gastos de empresa (viven
    // en la hoja "otros gastos" del general, antes "gastos VuelaTour" —
    // misma lectura, el dinero UNA vez). `tcFilasOM` (6-oct-2026) recoge el
    // T.C. de cada fila para el bloque «VUELATOUR (empresa)».
    const tcFilasOM: TcFilasOtrosMovimientos = {
      filas: [],
      sueltas: [],
      porCobrarVtUsd: [],
    };
    // COMISIONES A CARGO DEL AVIÓN (6-oct-2026, API 0.0.65): lo que cada
    // avión ya absorbió de cada vuelo, TAL CUAL de las filas de su libro.
    // «Otros movimientos» deja a VuelaTour solo su parte de la comisión
    // bancaria y, desde el 0.0.74 (13-oct-2026, invariante 61), muestra con
    // egreso $0.00 «a cargo del avión …» los pagos «Comisión del vendedor
    // (avión)» que ya restan los aviones en su columna COMISIONES (señal:
    // los pagos que la fila absorbió, `comision_vendedor_real_pagos > 0`;
    // nunca dos veces). Incluye las filas ANTERIORES a la vigencia que
    // absorben un pago «(avión)» (traen `comisiones_detalle`).
    const comisionesAvionPorVuelo = new Map<string, ComisionAvionDeVuelo[]>();
    for (const p of librosAviones) {
      for (const f of p.vuelos) {
        if (!f.vuelo_id || f.comisiones_detalle === undefined) continue;
        const lista = comisionesAvionPorVuelo.get(f.vuelo_id) ?? [];
        lista.push({
          matricula: p.matricula,
          banco_mxn: f.comision_banco_avion_mxn ?? 0,
          vendedor_mxn: f.comision_vendedor_real_mxn ?? 0,
          vendedor_absorbido: (f.comision_vendedor_real_pagos ?? 0) > 0,
        });
        comisionesAvionPorVuelo.set(f.vuelo_id, lista);
      }
    }
    // Las sueltas ING-n: SOLO los ingresos de VuelaTour (sin avión) de la
    // MISMA lectura (13-oct-2026, invariante 67): los asignados a un avión ya
    // suman en la cascada de su libro; aquí contarían dos veces.
    const otrosMovimientos = await this.buildOtrosMovimientos(
      d,
      h,
      memoTc,
      empresaYSueltos,
      memoFactura,
      tcFilasOM,
      { porVuelo: comisionesAvionPorVuelo },
      ingresosPartidos.empresa,
    );
    // PERMISOS AFAC como FILAS que SUMAN (13-oct-2026, API 0.0.74,
    // invariante 62; SUPERSEDE el bloque informativo de la invariante 53):
    // una fila «AFAC · matrícula» por avión REAL (orden de `librosAviones`,
    // EXTERNOS nunca), armada de los libros YA calculados — ingreso = su
    // provisión AFAC del periodo; su hoja «permisos» va CITADA con egreso
    // $0.00 «a cargo del avión» (revisión 13-oct-2026, confirmada por el
    // cliente el 14-oct-2026: ya resta en SU cascada; egresarla aquí la
    // contaba dos veces). Van al FINAL
    // de `filas` (pyservices las pinta después de los vuelos y antes de
    // «MOVIMIENTOS SIN AVIÓN / SIN VUELO») y su T.C. y su «por cobrar» 0 van
    // alineados en `tcFilasOM` — SIEMPRE después de `buildOtrosMovimientos`
    // (ya llenó `tcFilasOM`) y antes de `armarBalanceEmpresa`
    // (`movimientosConTc` LANZA si se desalinean). La bandera se asigna
    // DESPUÉS de construir el objeto: queda como la ÚLTIMA llave y, sin
    // filas AFAC, el payload es byte-idéntico al 0.0.73.
    //
    // AFAC POR VUELO (16-oct-2026, API 0.0.89, invariante 90) — SUPERSEDE
    // lo anterior: en lugar de UNA fila por avión, UNA fila por VUELO con
    // AFAC (fuente única pura `filasAfacPorVuelo`, de TODOS los libros
    // construidos —aviones y EXTERNOS—, ya calculados): INGRESO = lo
    // RESERVADO (`permiso_afac_mxn` de la fila, TAL CUAL; el avión lo sigue
    // cargando en su columna T), EGRESO = el COSTO REAL capturado por vuelo
    // (lo paga VuelaTour; la celda editable del libro en pantalla). Siguen al
    // FINAL de `filas`, contiguas, con su T.C. (el `tc_promedio` del libro de
    // su avión, como la fila por avión: sin reales el bloque VUELATOUR sale
    // igual) y su «por cobrar» 0 alineados en `tcFilasOM`, después de
    // `buildOtrosMovimientos` y antes de `armarBalanceEmpresa`. Los gastos
    // marcados «Pago de AFAC» van SOLO al resumen (`afac_resumen.pagos`):
    // no egresan aquí ni restan en ningún avión. Banderas DESPUÉS de
    // construir el objeto (últimas llaves); sin AFAC, byte a byte.
    const sbAfac = this.supabase.service;
    const afacDisponible = await afacRealDisponible(sbAfac);
    const contableAfac = await cierreMesDisponible(sbAfac);
    const vueloIdsAfac = [
      ...new Set(
        libros.flatMap((p) =>
          p.vuelos
            .filter((f) => f.fila_sombra !== true && f.vuelo_id)
            .map((f) => f.vuelo_id as string),
        ),
      ),
    ];
    const realesAfac = await leerAfacDeVuelos(sbAfac, vueloIdsAfac);
    const cerradosAfac = afacDisponible
      ? await cierresCerrados(sbAfac)
      : new Map<string, never>();
    const mesesCerradosAfac = new Map(
      [...cerradosAfac.values()].map((c) => [
        c.periodo,
        {
          periodo: c.periodo,
          cerrado_at: c.cerrado_at,
          cerrado_por_nombre: c.cerrado_por?.nombre ?? null,
        },
      ]),
    );
    // Mes CONTABLE de cada vuelo (decide si su celda es editable): solo hace
    // falta leerlo si hay meses cerrados (sin cierres no hay diferidos y el
    // mes es el de `fila.fecha`).
    const mesPorVueloAfac =
      afacDisponible && mesesCerradosAfac.size > 0
        ? await leerMesContableDeVuelos(sbAfac, vueloIdsAfac, contableAfac)
        : new Map<string, string | null>();
    // Pagos marcados SIN vuelo ni avión (los de «otros gastos»): MISMA
    // conversión que esa hoja (T.C. promedio de la flota).
    const pagosAfacSueltos = this.buildHoja(
      empresaYSueltos.pagosAfac,
      totalesFlota.tc_promedio,
      0,
      'pagos AFAC',
      pendientesEmpresa,
      { tcPorFila: true },
    );
    const afac = filasAfacPorVuelo({
      libros,
      reales: realesAfac,
      mesPorVuelo: mesPorVueloAfac,
      mesesCerrados: mesesCerradosAfac,
      disponible: afacDisponible,
      pagos: [
        ...pagosAfacLibros,
        ...pagosAfacSueltos.filas.map((f) => ({
          gasto_id: f.gasto_id ?? null,
          fecha: f.fecha,
          detalle: f.detalle,
          matricula: null,
          monto_mxn: f.monto_mxn,
          moneda_original: f.moneda_original,
          monto_original: f.monto_original,
        })),
      ],
      realesDelPeriodo: await leerAfacRealesDelPeriodo(
        sbAfac,
        d,
        h,
        contableAfac,
      ),
    });
    if (afac.filas.length > 0) {
      otrosMovimientos.filas.push(...afac.filas);
      tcFilasOM.filas.push(...afac.tcs);
      tcFilasOM.porCobrarVtUsd.push(...afac.filas.map(() => 0));
      otrosMovimientos.afac_por_vuelo = true;
    }
    if (afac.resumen) otrosMovimientos.afac_resumen = afac.resumen;
    // Hoja consolidada «otros ingresos aviones» (13-oct-2026, API 0.0.75,
    // invariante 67): las hojas «Otros ingresos» de los libros con filas,
    // fusionadas (cada fila con su matrícula y color). Sin filas en ningún
    // libro ⇒ null y el consolidado NO lleva la llave (pyservices no pinta
    // la hoja). Cada una YA suma en el bloque de su avión: no se recalcula.
    const oiFlota = fusionarOtrosIngresosFlota(libros);
    const consolidado: BalanceAvionPayload = {
      generado: new Date().toISOString(),
      matricula: 'FLOTA',
      modelo: null,
      avion_color: null,
      periodo_desde: d,
      periodo_hasta: h,
      permiso_afac_usd_hr: null,
      tc_promedio: totalesFlota.tc_promedio,
      horas_voladas_hr: totalesFlota.tiempo_vuelo,
      vuelos: libros
        .flatMap((p) =>
          p.vuelos.map((v) => ({ ...v, avion_color: p.avion_color ?? null })),
        )
        // Cronológico REAL entre aviones: orden_ts (salida planeada del
        // primer tramo del avión de la fila) desempata los días con varios
        // vuelos; fecha sola dejaba las filas en orden arbitrario y la
        // cadena de tacómetros parecía rota.
        .sort(
          (x, y) =>
            String(x.orden_ts ?? x.fecha ?? '').localeCompare(
              String(y.orden_ts ?? y.fecha ?? ''),
            ) || (Number(x.folio) || 0) - (Number(y.folio) || 0),
        ),
      totales: totalesFlota,
      gastos_indirectos: hojaFlota((p) => p.gastos_indirectos),
      // Hoja "refacciones" (29-ago): salidas de inventario de toda la flota,
      // con su costo vs venta al avión por fila (llenarCostoVentaRefacciones).
      refacciones: hojaFlota(
        (p) =>
          p.refacciones ?? { filas: [], total_mxn: 0, usd: 0, usd_hr: null },
      ),
      otros_gastos: hojaFlota((p) => p.otros_gastos),
      permisos: hojaFlota((p) => p.permisos),
      // Hoja COMBUSTIBLE de flota: mismas filas por avión (con litros) +
      // totales de litros y $/L promedio del periodo.
      combustible: (() => {
        const vaciaCombustible = {
          filas: [],
          total_mxn: 0,
          usd: 0,
          usd_hr: null,
        };
        const base = hojaFlota((p) => p.combustible ?? vaciaCombustible);
        const litrosTotalFlota = round2(
          libros.reduce((s, p) => s + (p.combustible?.litros_total ?? 0), 0),
        );
        return {
          ...base,
          litros_total: litrosTotalFlota,
          precio_litro_prom:
            litrosTotalFlota > 0 && base.total_mxn > 0
              ? round2(base.total_mxn / litrosTotalFlota)
              : null,
        };
      })(),
      // La hoja "balance" del general se pinta por BLOQUES desde `aviones`
      // (los socios son por avión): este campo no se renderiza.
      balance: {
        utilidad_antes_usd: 0,
        combustible_usd: null,
        gastos_indirectos_usd: null,
        otros_usd: null,
        permisos_usd: null,
        utilidad_despues_usd: null,
        por_cobrar_usd: 0,
        utilidad_cobrada_usd: null,
        socios: [],
      },
      // Pestaña "Otros movimientos" (calculada arriba).
      otros_movimientos: otrosMovimientos,
      pendientes: [
        // Cargas de combustible SIN avión: no aparecen en NINGÚN balance ni
        // en el reparto — el dinero jamás desaparece en silencio.
        ...(await this.pendienteGasSinAvion(d, h)),
        // NÓMINA SIN REPARTIR (invariante 91): no entra a ningún balance
        // hasta repartirla entre aviones en el módulo Nómina (solo con N > 0).
        ...[
          pendienteBalanceNominaSinRepartir(
            resumenNominaSinRepartir(empresaYSueltos.nominaSinRepartir),
          ),
        ].filter((x): x is string => x != null),
        // Hoja "otros gastos" del general (antes "gastos VuelaTour"):
        // gastos de empresa en USD sin ningún TC
        // (fila sin MXN) — mismos gritos que las hojas de gastos.
        ...pendientesEmpresa,
        // AFAC por vuelo (invariante 90): vuelos con reservado sin costo
        // real, diferencia contra los pagos marcados, pagos sin T.C. y
        // reales fuera de libro. Avisos: no bloquean.
        ...afac.pendientes,
        // Gastos de vuelos que no caen en NINGÚN libro (externo sin avión y
        // SIN fecha de vuelo): red de seguridad de la verificación 28-ago.
        ...(await this.pendienteGastosVueloSinLibro(d, h)),
        // Los vuelos EXTERNOS sin avión (y sus gastos / costo del operador)
        // viven en el libro EXTERNOS: sus pendientes salen abajo con el
        // prefijo "EXTERNOS:" como los de cualquier avión.
        ...libros.flatMap((p) =>
          p.pendientes.map((texto) => `${p.matricula}: ${texto}`),
        ),
      ],
      // ADITIVA (13-oct-2026, API 0.0.74, invariante 60): a diferencia de
      // `sin_provision_vendedor`, el consolidado SÍ la lleva: su hoja
      // «reporte horas FLOTA» se pinta con `_hoja_maestra(ws, cons, …)` y la
      // nota al pie de FACTURA VUELATOUR sale del `req` que recibe.
      factura_vuelatour_segun_cobros: true as const,
      // ADITIVA (14-oct-2026, API 0.0.77, invariante 60): la nota al pie de
      // FACTURA VUELATOUR dice que un anticipo devuelto no lleva factura.
      factura_vuelatour_devolucion: true as const,
      // ADITIVA (13-oct-2026, API 0.0.74, invariante 61): el consolidado
      // TAMBIÉN la lleva (como la de arriba y a diferencia de
      // `sin_provision_vendedor`): las notas de COMISIONES de la hoja de
      // vuelos del general salen del `req` = este consolidado.
      comision_vendedor_solo_gasto_real: true as const,
      // ADITIVA (13-oct-2026, API 0.0.75, invariante 67), ÚLTIMA llave y
      // SOLO con filas: la hoja «otros ingresos aviones» del general.
      ...(oiFlota ? { otros_ingresos_avion: oiFlota } : {}),
    };

    // ===== Bloque «VUELATOUR (empresa)» al final de la hoja "balance"
    // (6-oct-2026, API 0.0.59): participación como socia (los socios
    // `es_empresa` de cada bloque de avión) + ingresos − egresos propios de
    // «otros movimientos» (cada fila a USD con SU T.C.) − la hoja «otros
    // gastos» (su TOTAL USD exacto) + la utilidad de la tienda. Aritmética
    // en la fuente única PURA `balance-empresa.util.ts`; aquí solo se juntan
    // insumos que el general YA calculó (cero cálculos paralelos).
    const empresa = armarBalanceEmpresa({
      participaciones: participacionesEmpresa(librosAviones),
      movimientos: [
        ...movimientosConTc(
          otrosMovimientos.filas,
          tcFilasOM.filas,
          'filas',
          tcFilasOM.porCobrarVtUsd,
        ),
        ...movimientosConTc(
          otrosMovimientos.filas_sueltas,
          tcFilasOM.sueltas,
          'sueltas',
        ),
      ],
      otrosGastos: hojaGastosEmpresa,
      tcPromedio: totalesFlota.tc_promedio,
      inventario: inventarioTiendita,
      // La tienda lleva su propio balance (invariante 153): su utilidad no
      // suma aquí y el bloque lo dice (`tienda_aparte`).
      tiendaAparte: TIENDA_LLEVA_SU_BALANCE,
      // Solo la NOTA (13-oct-2026, API 0.0.74, invariante 61): si algún
      // avión absorbió un pago «Comisión del vendedor (avión)» de un vuelo
      // —la condición con que «otros movimientos» lo pinta «a cargo del
      // avión» con egreso $0.00—, la nota dice qué categoría egresa ahí.
      pagoVendedorACargoDelAvion: [...comisionesAvionPorVuelo.values()].some(
        (partes) => partes.some((x) => x.vendedor_absorbido),
      ),
      // Solo la NOTA (16-oct-2026, API 0.0.89, invariante 90): las filas
      // AFAC por vuelo ya entran a la aritmética por `movimientos` (cada una
      // ÷ el T.C. promedio de costos del libro de su avión: reservado ⇒
      // ingresos propios, costo real ⇒ egresos propios); la señal solo hace
      // que la nota lo diga.
      afacPorVuelo: afac.filas.length > 0,
      // VUELOS CON AVIONES EXTERNOS (27-oct-2026, API 0.0.112, invariante
      // 112): ingreso, gastos y utilidad del libro EXTERNOS (su utilidad
      // suma en el RESULTADO) y el resumen de cuántos fueron.
      externos: externosParaEmpresa(libroExternos),
    });

    const payload: BalanceGeneralPayload = {
      generado: new Date().toISOString(),
      periodo_desde: d,
      periodo_hasta: h,
      resumen,
      resumen_totales: {
        matricula: 'TOTALES',
        color: null,
        vuelos: acc.vuelos,
        horas: round2(acc.horas),
        horas_cobradas: round2(acc.horasCobradas),
        venta_mxn: round2(acc.venta),
        costo_mxn: round2(acc.costo),
        combustible_mxn: round2(acc.combustible),
        comisiones_mxn: round2(acc.comisiones),
        ganancia_mxn: round2(acc.ganancia),
        cobrado_mxn: round2(acc.cobrado),
        por_cobrar_mxn: round2(acc.porCobrar),
        pendientes: acc.pendientes,
      },
      consolidado,
      // Bloques de la hoja "balance" (socios por avión): SOLO aviones
      // reales — el libro EXTERNOS no genera bloque.
      aviones: librosAviones,
      // Hoja "otros gastos" del general (29-ago; renombrada 1-sep-2026,
      // antes "gastos VuelaTour"): gastos de EMPRESA del periodo —
      // egresos de VuelaTour, fuera de toda cascada por avión.
      gastos_empresa: hojaGastosEmpresa,
      // Hoja "inventario" (tiendita, 30-ago): resumen por ítem del periodo.
      // Desde el 10-dic-2026 (invariante 153) NO viaja: es del balance de
      // la tienda.
      ...(inventarioTiendita ? { inventario: inventarioTiendita } : {}),
      // Bloque «VUELATOUR (empresa)» de la hoja "balance" (6-oct-2026).
      empresa,
      // «Balance mensual» o «Balance general» (6-oct-2026, API 0.0.64): AL
      // FINAL (aditivo). Solo elige la presentación en pyservices.
      variante: modo,
      // BALANCE EN PESOS (18-oct-2026, API 0.0.94, invariante 92; ADITIVA):
      // cada bloque de avión y el de la empresa traen su cascada en pesos;
      // con esta bandera pyservices los pinta como lo principal.
      balance_en_pesos: true as const,
      // USD GASTO POR GASTO (19-oct-2026, API 0.0.98, invariante 96).
      usd_por_gasto: true as const,
      // CIERRE DE MES (16-oct-2026, API 0.0.88, invariante 89; ADITIVOS al
      // final, solo con la migración): las listas de TODOS los libros y el
      // resumen por matrícula para el bloque «CIERRE DEL MES» del RESUMEN.
      ...cierreDelGeneral(libros),
    };
    return { payload, desde: d, hasta: h, modo };
  }

  /** Periodo default: mes corriente EN HORA CANCÚN (no UTC). */
  /**
   * Última llegada de tacómetro del avión ANTES del periodo (siembra de la
   * cadena de saltos): el horómetro solo sube, así que max(taco_llegada)
   * previa = la última cronológica — sin ordenar por columna embebida.
   * Misma herencia escala-primero que el resto del libro. null si no hay.
   */
  private async ultimaLlegadaAntesDe(
    aircraftId: string,
    desde: string,
  ): Promise<number | null> {
    const corte = `${desde}T00:00:00-05:00`;
    const sb = this.supabase.service;
    const [propias, heredadas] = await Promise.all([
      sb
        .from('escala')
        .select('taco_llegada, vuelo:vuelo_id!inner(fecha_vuelo)')
        .eq('aeronave_id', aircraftId)
        .is('cancelada_at', null)
        .not('taco_llegada', 'is', null)
        // eje REAL a propósito (invariante 89): siembra de la cadena de tacómetros (horas)
        .lt('vuelo.fecha_vuelo', corte)
        .order('taco_llegada', { ascending: false })
        .limit(1),
      sb
        .from('escala')
        .select('taco_llegada, vuelo:vuelo_id!inner(fecha_vuelo, aeronave_id)')
        .is('aeronave_id', null)
        .eq('vuelo.aeronave_id', aircraftId)
        .is('cancelada_at', null)
        .not('taco_llegada', 'is', null)
        // eje REAL a propósito (invariante 89): siembra de la cadena de tacómetros (horas)
        .lt('vuelo.fecha_vuelo', corte)
        .order('taco_llegada', { ascending: false })
        .limit(1),
    ]);
    // Best-effort: sin siembra la primera fila simplemente no se valida.
    if (propias.error || heredadas.error) return null;
    const candidatos = [...(propias.data ?? []), ...(heredadas.data ?? [])]
      .map((e) => Number((e as { taco_llegada: unknown }).taco_llegada))
      .filter((n) => Number.isFinite(n));
    return candidatos.length ? Math.max(...candidatos) : null;
  }

  private mesCorrienteCancun(): { desde: string; hasta: string } {
    const hoy = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Cancun',
    }).format(new Date()); // YYYY-MM-DD
    const [y, m] = [Number(hoy.slice(0, 4)), Number(hoy.slice(5, 7))];
    const ultimoDia = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return {
      desde: `${hoy.slice(0, 7)}-01`,
      hasta: `${hoy.slice(0, 7)}-${String(ultimoDia).padStart(2, '0')}`,
    };
  }

  /**
   * TC OFICIAL de respaldo por vuelo — FUENTE ÚNICA de la cadena (28-ago):
   * solo para vuelos SIN tc_usd_mxn capturado → TC oficial de referencia
   * (open.er-api diario / BCE-frankfurter histórico, vía
   * `TipoCambioService.oficialDetallePara`) del día Cancún de la COTIZACIÓN
   * (fecha_solicitud; si no, el del vuelo). La usan la hoja maestra (PASO 0
   * de buildPayload) y la pestaña "Otros movimientos" del general: un mismo
   * vuelo se convierte con el MISMO K en ambos lados (antes la pestaña
   * usaba monto_total_mxn/monto_total_usd sin respaldo oficial y los pesos
   * no cuadraban entre hojas). Devuelve el DETALLE por vuelo (tc, fuente y
   * día real del dato) para que la fila lo publique.
   */
  private async tcOficialPorVuelos(
    vuelos: ReadonlyArray<{
      id: string;
      tc_usd_mxn?: unknown;
      fecha_solicitud?: unknown;
      fecha_vuelo?: unknown;
    }>,
    // Memo por DÍA compartido entre libros (latencia, 28-ago): el general
    // llamaba al TC oficial en serie por cada vuelo sin TC, por cada avión
    // y otra vez para la pestaña. Mismo día → misma promesa; cero cambio
    // numérico.
    memoPorDia: Map<string, Promise<TipoCambioDetalle | null>> = new Map(),
  ): Promise<Map<string, TipoCambioDetalle>> {
    const out = new Map<string, TipoCambioDetalle>();
    const str = (x: unknown): string | null =>
      typeof x === 'string' && x ? x : null;
    // Día de cada vuelo sin TC capturado (null = sin fecha: sin respaldo).
    const diaPorVuelo = new Map<string, string>();
    for (const v of vuelos) {
      if (pos(v.tc_usd_mxn) != null) continue;
      const dia = diaCancun(str(v.fecha_solicitud) ?? str(v.fecha_vuelo));
      if (dia) diaPorVuelo.set(v.id, dia);
    }
    const porDia = await this.tcOficialDeDias(diaPorVuelo.values(), memoPorDia);
    for (const [vueloId, dia] of diaPorVuelo) {
      const det = porDia.get(dia);
      if (det != null) out.set(vueloId, det);
    }
    return out;
  }

  /**
   * T.C. OFICIAL de varios DÍAS (YYYY-MM-DD) — la ÚNICA puerta del balance
   * a `TipoCambioService.oficialDetallePara`. La usan el respaldo de K por
   * vuelo (`tcOficialPorVuelos`), las sueltas en pesos de «otros
   * movimientos» (bloque VUELATOUR) y el T.C. de respaldo de las hojas de un
   * avión SIN vuelos. Devuelve el detalle de cada día CON dato (un día sin
   * dato no viene en el mapa). Nunca lanza.
   *
   * Verificación 28-ago: los días se resolvían EN SERIE (await dentro del
   * for) — el primer balance de un mes sin filas en tipo_cambio_oficial
   * pedía ~25 días al BCE uno tras otro. Ahora TODAS las promesas por día
   * se crean primero (memo compartido entre libros: un día = una promesa)
   * y se esperan después, con concurrencia acotada (~5 a la vez) para no
   * saturar a los proveedores. Revisión 6-oct-2026: el T.C. de las sueltas
   * del bloque VUELATOUR pasaba por un atajo SIN ese límite (todas las
   * descargas a la vez); hoy todo camino entra por aquí. `oficialDetallePara`
   * nunca lanza; el catch es defensa (un día sin dato → sin respaldo, jamás
   * rompe el libro).
   */
  private async tcOficialDeDias(
    dias: Iterable<string>,
    memoPorDia: Map<string, Promise<TipoCambioDetalle | null>>,
  ): Promise<Map<string, TipoCambioDetalle>> {
    const unicos = [...new Set(dias)].filter((d) =>
      /^\d{4}-\d{2}-\d{2}$/.test(d),
    );
    const MAX_CONCURRENTES = 5;
    let activos = 0;
    const cola: Array<() => void> = [];
    const adquirir = (): Promise<void> =>
      new Promise<void>((res) => {
        if (activos < MAX_CONCURRENTES) {
          activos += 1;
          res();
        } else {
          cola.push(() => {
            activos += 1;
            res();
          });
        }
      });
    const liberar = (): void => {
      activos -= 1;
      const siguiente = cola.shift();
      if (siguiente) siguiente();
    };
    for (const dia of unicos) {
      if (memoPorDia.has(dia)) continue;
      memoPorDia.set(
        dia,
        (async (): Promise<TipoCambioDetalle | null> => {
          await adquirir();
          try {
            return await this.tipoCambio.oficialDetallePara(dia);
          } catch {
            return null;
          } finally {
            liberar();
          }
        })(),
      );
    }
    const out = new Map<string, TipoCambioDetalle>();
    for (const dia of unicos) {
      const det = await memoPorDia.get(dia);
      if (det != null && det.tc > 0) out.set(dia, det);
    }
    return out;
  }

  /**
   * Cobros de los vuelos del libro con el nombre de quien los REGISTRÓ
   * (6-oct-2026, API 0.0.60; revisión del mismo día).
   *
   * Camino normal: UNA consulta con el embed `COBRO_LIBRO_EMBED_REGISTRO`.
   * Si PostgREST NO resuelve ese embed (`esEmbedNoResuelto`: caché de esquema
   * sin la relación, FK renombrada…), el libro NO se cae por un nombre: se
   * repite la consulta SIN el embed y los nombres se leen en lote con
   * `fetchNombresUsuarios` (nunca lanza; si falla, `registro` sale null y
   * `cobrado_con` sin «Registró»). Los números son los MISMOS en los dos
   * caminos (spec). Cualquier OTRO error se devuelve tal cual y tumba el libro
   * como siempre: un balance sin cobros sería una mentira numérica.
   */
  private async leerCobrosDelLibro(
    vueloIds: ReadonlyArray<string>,
    matricula: string,
  ): Promise<LecturaCobrosLibro> {
    const sb = this.supabase.service;
    const consulta = async (cols: string): Promise<LecturaCobrosLibro> => {
      const { data, error } = await sb
        .from('cobro_vuelo')
        .select(cols)
        .in('vuelo_id', [...vueloIds])
        .order('fecha_cobro', { ascending: true });
      return { data: data ?? null, error };
    };
    const conNombre = await consulta(
      `${COBRO_LIBRO_COLS}, ${COBRO_LIBRO_EMBED_REGISTRO}`,
    );
    if (!conNombre.error || !esEmbedNoResuelto(conNombre.error)) {
      return this.conEtiquetaDeUtilidades(conNombre);
    }
    this.logger.warn(
      `Balance ${matricula}: PostgREST no resolvió el embed de quién registró los cobros (${conNombre.error.message}); se leen los cobros sin él y los nombres en lote.`,
    );
    const sinNombre = await consulta(COBRO_LIBRO_COLS);
    if (sinNombre.error) return sinNombre;
    const filas = (sinNombre.data ?? []) as CobroRow[];
    const nombres = await fetchNombresUsuarios(
      sb,
      filas.map((c) => c.registrado_por),
    );
    return this.conEtiquetaDeUtilidades({
      data: filas.map((c) => {
        const nombre = c.registrado_por ? nombres.get(c.registrado_por) : null;
        // Misma forma que el embed (objeto `{ nombre }` o null): el armador
        // la lee con `nombreDeRelacionUsuario`, sin saber por qué camino vino.
        return { ...c, registro: nombre ? { nombre } : null };
      }),
      error: null,
    });
  }

  /**
   * COBROS CON UTILIDADES DEL SOCIO (23-nov-2026, invariante 143): su
   * `metodo_cobro` es `OTRO`; aquí ganan `etiqueta_utilidades` («Utilidades
   * del socio (Macedo)») para la nota «cómo se cobró». Cero consultas si el
   * libro no trae ningún cobro `OTRO`; sin la migración, nada cambia. El
   * dinero no se toca: solo la etiqueta.
   */
  private async conEtiquetaDeUtilidades(
    l: LecturaCobrosLibro,
  ): Promise<LecturaCobrosLibro> {
    if (l.error || !l.data) return l;
    const filas = l.data as CobroRow[];
    const vuelos = [
      ...new Set(
        filas
          .filter((c) => c.metodo_cobro === METODO_COBRO_UTILIDADES)
          .map((c) => c.vuelo_id),
      ),
    ];
    if (vuelos.length === 0) return l;
    const etiquetas = await etiquetasUtilidadesDeVuelos(
      this.supabase.service,
      vuelos,
    );
    if (etiquetas.size === 0) return l;
    return {
      data: filas.map((c) => {
        const etiqueta =
          c.metodo_cobro === METODO_COBRO_UTILIDADES
            ? etiquetas.get(claveCobroUtilidades(c))
            : undefined;
        return etiqueta ? { ...c, etiqueta_utilidades: etiqueta } : c;
      }),
      error: null,
    };
  }

  /**
   * Etiqueta «FACTURA VUELATOUR» de cada vuelo (30-sep-2026) sobre la FUENTE
   * ÚNICA `etiquetasFacturaDeVuelos`, con MEMO POR VUELO compartido entre
   * los libros del general y la pestaña «Otros movimientos» (mismo patrón
   * que `memoTc`): solo se consultan los vuelos que el memo aún no tiene, en
   * UN lote (la helper parte en bloques de 200) — un vuelo multi-avión o ya
   * leído por la hoja principal no se vuelve a pedir. Devuelve solo los
   * vuelos CON etiqueta (mismo contrato que la helper). Un fallo de lectura
   * rechaza TODAS las promesas del lote: quien espera recibe el error (nunca
   * una etiqueta vacía inventada). Desde el 13-oct-2026 (invariante 60) la
   * etiqueta puede ser «Pendiente de factura» / «No lleva factura» y la
   * ausencia significa «sin cobros» (la helper ya lo decide: sin lógica aquí).
   */
  private async etiquetasFacturaMemo(
    vueloIds: ReadonlyArray<string>,
    memo: Map<string, Promise<string | null>>,
  ): Promise<Map<string, string>> {
    const ids = [...new Set(vueloIds.filter(Boolean))];
    const faltan = ids.filter((id) => !memo.has(id));
    if (faltan.length > 0) {
      const lote = etiquetasFacturaDeVuelos(this.supabase.service, faltan);
      for (const id of faltan) {
        memo.set(
          id,
          lote.then((m) => m.get(id) ?? null),
        );
      }
    }
    const etiquetas = await Promise.all(ids.map((id) => memo.get(id)!));
    const out = new Map<string, string>();
    ids.forEach((id, i) => {
      const etiqueta = etiquetas[i];
      if (etiqueta) out.set(id, etiqueta);
    });
    return out;
  }

  /**
   * Libro de UN avión (`aircraftId`) o, con `aircraftId = null`, el libro
   * EXTERNOS (regla 28-ago tarde): los vuelos de operador ajeno SIN avión
   * de referencia (es_externo = true, aeronave_id null) con el MISMO
   * row-loop — solo cambian las consultas. En modo externos: avión pseudo
   * 'EXTERNOS' (sin permiso AFAC, sin servicio, sin socios), sin
   * compartidos ni gastos sin vuelo ni reparto parcial (hojas de
   * indirectos/otros/permisos vacías salvo PERMISO/INDIRECTO ligados a esos
   * vuelos; hoja combustible = GAS de esos vuelos SIN avión sellado — con
   * avión de flota vive en la hoja de ese avión), TODOS los gastos de esos
   * vuelos sin importar su
   * aeronave_id (no hay avión de flota que los reclame), sin tacos (horas
   * vacías), cobros/facturas por vuelo_id y K = tc_usd_mxn ?? oficial como
   * cualquier vuelo. El costo del operador entra a OPERACIONES en la fila.
   */
  /**
   * FILAS SOMBRA del libro (invariante 89, solo con la migración): vuelos
   * que VOLARON en el periodo (`fecha_vuelo`) —propios, compartidos (tramo
   * vivo de este avión) o externos sin avión— pero que un cierre difirió
   * FUERA del periodo (`fecha_contable` fuera). Se AGREGAN a `vuelos` y se
   * devuelven sus ids.
   */
  private async vuelosSombraDelLibro(
    aircraftId: string | null,
    desde: string,
    hasta: string,
    vuelos: VueloRow[],
  ): Promise<Set<string>> {
    const sb = this.supabase.service;
    const cols = `${VUELO_COLS}${colsVueloContable(true)}`;
    const desdeTs = `${desde}T00:00:00-05:00`;
    const hastaTs = `${hasta}T23:59:59-05:00`;
    const base = sb
      .from('vuelo')
      .select(cols)
      .not('periodo_contable', 'is', null)
      // eje REAL a propósito (invariante 89): SOMBRAS: los que VOLARON en el periodo (solo horas)
      .gte('fecha_vuelo', desdeTs)
      .lte('fecha_vuelo', hastaTs);
    const propiosRes = await (aircraftId == null
      ? base.eq('es_externo', true).is('aeronave_id', null)
      : base.eq('aeronave_id', aircraftId));
    if (propiosRes.error) throw new Error(propiosRes.error.message);
    const candidatos = (propiosRes.data ?? []) as unknown as VueloRow[];
    if (aircraftId != null) {
      const { data: esc, error: escErr } = await sb
        .from('escala')
        .select('vuelo_id, vuelo:vuelo_id!inner(fecha_vuelo, periodo_contable)')
        .eq('aeronave_id', aircraftId)
        .is('cancelada_at', null)
        .not('vuelo.periodo_contable', 'is', null)
        // eje REAL a propósito (invariante 89): SOMBRAS compartidas: tramo vivo de este avión (solo horas)
        .gte('vuelo.fecha_vuelo', desdeTs)
        .lte('vuelo.fecha_vuelo', hastaTs);
      if (escErr) throw new Error(escErr.message);
      const ya = new Set(candidatos.map((v) => v.id));
      const ajenos = [
        ...new Set(
          ((esc ?? []) as Array<{ vuelo_id: string }>)
            .map((e) => e.vuelo_id)
            .filter((id) => !ya.has(id)),
        ),
      ];
      if (ajenos.length > 0) {
        const { data: comp, error: compErr } = await sb
          .from('vuelo')
          .select(cols)
          .in('id', ajenos);
        if (compErr) throw new Error(compErr.message);
        candidatos.push(...((comp ?? []) as unknown as VueloRow[]));
      }
    }
    const enLibro = new Set(vuelos.map((v) => v.id));
    const ids = new Set<string>();
    for (const v of candidatos) {
      if (enLibro.has(v.id)) continue;
      if (papelContableEnPeriodo(v, desde, hasta) !== 'sombra') continue;
      vuelos.push(v);
      enLibro.add(v.id);
      ids.add(v.id);
    }
    return ids;
  }

  /**
   * CIERRE DEL LIBRO (invariante 89): aplica las filas SOMBRA / QUE VIENEN
   * (`cierre-balance.util`), marca en un mes ABIERTO los vuelos que
   * `decisionDiferir` pasaría al cerrar y arma el bloque raíz `cierre`. Las
   * cifras de los diferidos son las de la bitácora del cierre (al corte).
   */
  private async cierreDelLibro(ctx: {
    desde: string;
    hasta: string;
    vuelos: VueloRow[];
    sombraIds: ReadonlySet<string>;
    filasVuelo: BalanceAvionVueloPayload[];
    cobrosPorVuelo: Map<string, CobroRow[]>;
    tcOficialPorVuelo: Map<string, TipoCambioDetalle>;
    clientesInternos: ReadonlySet<string>;
    matriculaLibro: string | null;
    /** El avión del libro (null = EXTERNOS). */
    aeronaveId: string | null;
  }): Promise<BalanceCierrePayload> {
    const sb = this.supabase.service;
    const mes = mesCalendarioDeRango(ctx.desde, ctx.hasta);
    const fila = mes
      ? ((await leerCierresMes(sb)).find((f) => f.periodo === mes) ?? null)
      : null;
    // CIERRE POR AVIÓN (23-oct-2026, invariante 105): el libro de un avión
    // dice el estado de ESE avión (+ `estado_flota`); EXTERNOS, el de la
    // flota. Sin la migración por avión, el de la fila global (0.0.103).
    const flota = mes ? await resumenCierreFlota(sb, mes, fila) : null;
    const filaAvion =
      flota && ctx.aeronaveId
        ? (flota.filasAvion.find((f) => f.aeronave_id === ctx.aeronaveId) ??
          null)
        : null;
    const estado: EstadoMesFlota = flota
      ? ctx.aeronaveId
        ? bloqueCierreAvion(filaAvion, fila).estado
        : flota.estado
      : (fila?.estado ?? 'ABIERTO');
    const sellos = filaAvion ?? fila;
    const porId = new Map(ctx.vuelos.map((v) => [v.id, v]));
    const papeles = new Map(
      ctx.vuelos.map((v) => [
        v.id,
        ctx.sombraIds.has(v.id)
          ? ('sombra' as const)
          : papelContableEnPeriodo(v, ctx.desde, ctx.hasta),
      ]),
    );
    const bitacora = await leerDiferimientos(
      sb,
      ctx.vuelos
        .filter((v) => {
          const p = papeles.get(v.id);
          return p === 'sombra' || p === 'viene';
        })
        .map((v) => v.id),
    );
    const pasan: BalanceCierreVueloPayload[] = [];
    const vienen: BalanceCierreVueloPayload[] = [];
    const pasarian: BalanceCierreVueloPayload[] = [];
    const ultimo = mes ? rangoDelMes(mes).hasta : null;
    const destinoAbierto =
      mes && estado !== 'CERRADO' ? mesSiguienteDe(mes) : null;
    // Decisión con la que cada fila pasaría (la marca corta la lee).
    const decisionPasaria = new Map<
      BalanceAvionVueloPayload,
      DecisionDiferir
    >();
    // Mes ABIERTO: ¿esta fila pasaría al cerrar? (la MISMA decisión del
    // cierre). Si sí, la agrega a `pasarian` y devuelve true.
    const pasariaAlCerrar = (
      f: BalanceAvionVueloPayload,
      v: VueloRow,
    ): boolean => {
      if (
        !destinoAbierto ||
        !ultimo ||
        v.estado !== 'COMPLETADO' ||
        f.cancelado === true ||
        (f.participacion ?? 1) <= 0 ||
        // Un avión cerrado ya decidió que se queda (regla 2, inv. 105).
        flota?.decididos.has(v.id) === true
      )
        return false;
      const d = decisionDiferir(
        {
          estado: v.estado,
          monto_total_usd: v.monto_total_usd,
          tc_usd_mxn:
            pos(v.tc_usd_mxn) ?? ctx.tcOficialPorVuelo.get(v.id)?.tc ?? null,
          k_cotizacion: pos(v.tc_usd_mxn),
          cliente_interno: v.cliente_id
            ? ctx.clientesInternos.has(v.cliente_id)
            : false,
        },
        ctx.cobrosPorVuelo.get(v.id) ?? [],
        ultimo,
      );
      if (!d) return false;
      pasarian.push(
        itemCierreDeFila(f, ctx.matriculaLibro, {
          venta_usd: d.venta_usd,
          cobrado_usd: d.cobrado_usd,
          por_cobrar_usd: d.por_cobrar_usd,
          destino: destinoAbierto,
          leyenda: leyendaPasara(destinoAbierto, d),
          motivo: d.motivo,
          cobrado_despues_usd: d.cobrado_posterior_usd,
          fecha_cobro_despues: d.fecha_cobro_posterior,
        }),
      );
      decisionPasaria.set(f, d);
      return true;
    };
    for (const f of ctx.filasVuelo) {
      const v = f.vuelo_id ? porId.get(f.vuelo_id) : undefined;
      if (!v) {
        marcarFilaNormal(f);
        continue;
      }
      const papel = papeles.get(v.id);
      if (papel === 'sombra') {
        const real = mesRealDeVuelo(v);
        const sal = real ? salidaDeVuelo(v.id, real, bitacora) : null;
        const destino = sal?.destino ?? mesContableDeVuelo(v) ?? '';
        const ventaUsd =
          sal?.venta_usd ?? round2(Number(v.monto_total_usd) || 0);
        const cobradoUsd = sal?.cobrado_usd ?? 0;
        const item = itemCierreDeFila(f, ctx.matriculaLibro, {
          venta_usd: ventaUsd,
          cobrado_usd: cobradoUsd,
          por_cobrar_usd: sal?.por_cobrar_usd ?? round2(ventaUsd - cobradoUsd),
          destino,
          leyenda: '',
          ...(sal?.motivo ? { motivo: sal.motivo } : {}),
        });
        const leyenda = destino
          ? leyendaSombraBalance(destino, item, sal?.motivo ?? null)
          : 'Pasa a otro mes';
        item.leyenda = leyenda;
        pasan.push(item);
        aplicarFilaSombra(f, destino, leyenda);
        continue;
      }
      if (papel === 'viene') {
        const contableMes = mesContableDeVuelo(v);
        const origen =
          (contableMes ? origenDeVuelo(v, contableMes, bitacora) : null) ??
          mesRealDeVuelo(v) ??
          '';
        const b = bitacora.find(
          (x) => x.vuelo_id === v.id && x.destino === contableMes,
        );
        vienen.push(
          itemCierreDeFila(f, ctx.matriculaLibro, {
            venta_usd: b?.venta_usd ?? round2(Number(v.monto_total_usd) || 0),
            cobrado_usd: b?.cobrado_usd ?? null,
            por_cobrar_usd: b?.por_cobrar_usd ?? null,
            origen,
            leyenda: leyendaVieneDe(origen),
          }),
        );
        aplicarFilaViene(f, origen);
        // Mes ABIERTO: un vuelo que VIENE de un mes anterior y sigue sin
        // cobrar también pasaría al cerrar este mes (misma decisión que
        // una fila normal; la marca dice las dos cosas).
        if (pasariaAlCerrar(f, v)) {
          f.cierre_marca = `${leyendaVieneDe(origen)} · ${leyendaPasariaBalance(
            destinoAbierto as string,
            decisionPasaria.get(f),
          )}`;
          f.diferido_a = destinoAbierto;
        }
        continue;
      }
      marcarFilaNormal(f);
      if (pasariaAlCerrar(f, v)) {
        f.cierre_marca = leyendaPasariaBalance(
          destinoAbierto as string,
          decisionPasaria.get(f),
        );
        f.diferido_a = destinoAbierto;
      }
    }
    return {
      disponible: true,
      periodo: mes,
      estado,
      cerrado_at: sellos?.cerrado_at ?? null,
      cerrado_por_nombre: sellos?.cerrado_por?.nombre ?? null,
      reabierto_at: sellos?.reabierto_at ?? null,
      reabierto_por_nombre: sellos?.reabierto_por?.nombre ?? null,
      pasan,
      vienen,
      pasarian,
      ...(flota
        ? {
            estado_flota: flota.estado,
            aviones_activos: flota.aviones_activos,
            aviones_cerrados: flota.aviones_cerrados,
          }
        : {}),
    };
  }

  /**
   * ENTREGAS A SOCIOS VIVAS (21-oct-2026, invariante 100): TODAS las filas
   * sin borrar de `reparto_pago` (cada libro filtra las de su avión y sus
   * meses con `entregasPorSocioDelAvion`); UNA lectura por libro individual
   * y UNA para todo el general. `null` = la cuenta corriente de los socios
   * no está disponible (migración `20261020000006` sin aplicar: el lector
   * dice que no o responde `SIN_MIGRACION`) ⇒ las llaves de entregas NO
   * viajan — jamás un 0 inventado. Cualquier OTRO fallo de lectura TUMBA el
   * libro, como el de cobros o gastos (nunca un Excel con la columna vacía
   * en silencio).
   */
  private async entregasSociosVivas(): Promise<RepartoPagoRow[] | null> {
    const lector = lectorCuentaSocios(this.supabase.service);
    if (!(await lector.disponible())) return null;
    let vivas: RepartoPagoRow[] | typeof SIN_MIGRACION;
    try {
      vivas = await lector.entregasVivas();
    } catch (e: unknown) {
      throw new Error(
        `Balance: fallo al leer las entregas a socios: ${
          e instanceof Error ? e.message : String(e)
        }`,
      );
    }
    return vivas === SIN_MIGRACION ? null : vivas;
  }

  /**
   * Nombre y `es_empresa` de socios que recibieron entregas «por este
   * avión» pero NO están vigentes en el periodo (invariante 100): primero
   * su fila de `aeronave_socio` de otra vigencia (ya leída), si no, una
   * lectura de `usuario` por lote (el lector de la cuenta).
   */
  private async identidadSociosFuera(
    ids: ReadonlyArray<string>,
    sociosAll: ReadonlyArray<SocioRow>,
  ): Promise<Map<string, { nombre: string; es_empresa: boolean }>> {
    const out = new Map<string, { nombre: string; es_empresa: boolean }>();
    for (const s of sociosAll) {
      if (!ids.includes(s.socio_id) || out.has(s.socio_id)) continue;
      const u = Array.isArray(s.usuario) ? s.usuario[0] : s.usuario;
      if (u?.nombre) {
        out.set(s.socio_id, {
          nombre: u.nombre,
          es_empresa: u.es_empresa === true,
        });
      }
    }
    const faltan = ids.filter((id) => !out.has(id));
    if (faltan.length > 0) {
      const usuarios = await lectorCuentaSocios(this.supabase.service).usuarios(
        faltan,
      );
      for (const id of faltan) {
        const u = usuarios.get(id);
        out.set(id, {
          nombre: u?.nombre ?? 'Socio',
          es_empresa: u?.es_empresa === true,
        });
      }
    }
    return out;
  }

  private async buildPayload(
    aircraftId: string | null,
    desde: string,
    hasta: string,
    memoTc: Map<string, Promise<TipoCambioDetalle | null>> = new Map(),
    // Etiqueta «FACTURA VUELATOUR» por vuelo (30-sep-2026): memo compartido
    // entre los libros del general y «otros movimientos» — un vuelo se
    // consulta UNA vez (ver `etiquetasFacturaMemo`).
    memoFactura: Map<string, Promise<string | null>> = new Map(),
    // Primer día de las comisiones a cargo del avión (6-oct-2026, API
    // 0.0.65): el general la lee UNA vez para todos sus libros; sin ella
    // (libro individual) se lee aquí.
    vigenciaComisiones?: string,
    // Ingresos de resultado YA partidos (13-oct-2026, API 0.0.75,
    // invariante 67): el general los lee UNA vez para todos sus libros y
    // «otros movimientos»; sin ellos (libro individual) se leen aquí.
    ingresosPartidos?: IngresosDeResultadoPartidos,
    // ENTREGAS A SOCIOS (21-oct-2026, invariante 100): las filas VIVAS de
    // `reparto_pago`, leídas UNA vez por el general para todos sus bloques;
    // sin ellas (`undefined`, libro individual) se leen aquí. `null` = la
    // cuenta corriente no está disponible ⇒ las llaves no viajan.
    entregasSocios?: RepartoPagoRow[] | null,
  ): Promise<BalanceAvionPayload> {
    const sb = this.supabase.service;
    const modoExternos = aircraftId == null;
    const vigencia = vigenciaComisiones ?? (await this.vigenciaComisiones());
    // CIERRE DE MES (16-oct-2026, invariante 89): con la migración los
    // vuelos del DINERO se leen por `fecha_contable` (un vuelo diferido
    // cuenta completo en el mes destino) y los que VOLARON aquí pero se
    // difirieron fuera entran como FILA SOMBRA (horas reales, dinero null).
    // Sin ella `contable = false` ⇒ `fecha_vuelo`, byte a byte 0.0.87.
    const contable = await cierreMesDisponible(sb);
    const colDinero = colPeriodoContable(contable);
    const colDineroEmb = colPeriodoContable(contable, 'vuelo');
    const vueloCols = `${VUELO_COLS}${colsVueloContable(contable)}`;
    const embVuelo = contable
      ? 'vuelo:vuelo_id!inner(fecha_vuelo, fecha_contable)'
      : 'vuelo:vuelo_id!inner(fecha_vuelo)';

    interface AvionBalance {
      id: string | null;
      matricula: string;
      modelo: string | null;
      permiso_afac_usd_hr: unknown;
      servicio_intervalos: unknown;
      servicio_horas_base: unknown;
    }
    let avion: AvionBalance;
    if (modoExternos) {
      avion = {
        id: null,
        matricula: 'EXTERNOS',
        modelo: null,
        permiso_afac_usd_hr: null,
        servicio_intervalos: [],
        servicio_horas_base: 0,
      };
    } else {
      const { data: avionRow, error: avionErr } = await sb
        .from('aeronave')
        .select(
          'id, matricula, modelo, permiso_afac_usd_hr, servicio_intervalos, servicio_horas_base',
        )
        .eq('id', aircraftId)
        .maybeSingle();
      if (avionErr) throw new Error(avionErr.message);
      if (!avionRow)
        throw new NotFoundException(`Aeronave ${aircraftId} not found`);
      avion = avionRow;
    }
    const matricula = avion.matricula;
    // Reserva de overhaul del avión (tarifa Σ de los motores). FUENTE ÚNICA
    // `common/reserva-overhaul.util` (19-oct-2026, API 0.0.98, invariante
    // 96): el balance solo la MUESTRA como bloque informativo (no la resta);
    // el reparto a socios la descuenta con la misma aritmética.
    // CON VIGENCIA (10-nov-2026, API 0.0.135, invariante 130): lector ÚNICO
    // (`reserva_overhaul_vigencia`; sin la migración, la legada «desde
    // siempre»), el mismo del reparto.
    let tarifasReserva: TarifaReservaVigente[] = [];
    if (!modoExternos && aircraftId) {
      try {
        tarifasReserva = (await leerTarifasReserva(sb, aircraftId)).tarifas;
      } catch (e) {
        throw new Error(
          `Balance ${matricula}: fallo al leer la reserva de overhaul: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }
    // Prefijo de los pendientes a nivel libro ("Avión XB-PEV: …" /
    // "Externos: …").
    const etiquetaAvion = modoExternos ? 'Externos' : `Avión ${matricula}`;

    // TODOS los estados, CANCELADO incluido: el Excel registra vuelos
    // cancelados con costos ya incurridos (se marcan por estado).
    // Modo externos: es_externo = true AND aeronave_id IS NULL (los externos
    // CON avión de referencia viven en el libro de ese avión).
    const vuelosQuery = sb.from('vuelo').select(vueloCols);
    const vuelosRes = await (
      modoExternos
        ? vuelosQuery.eq('es_externo', true).is('aeronave_id', null)
        : vuelosQuery.eq('aeronave_id', aircraftId)
    )
      .gte(colDinero, `${desde}T00:00:00-05:00`)
      .lte(colDinero, `${hasta}T23:59:59-05:00`)
      .order('fecha_vuelo', { ascending: true });
    if (vuelosRes.error) throw new Error(vuelosRes.error.message);
    const vuelos = (vuelosRes.data ?? []) as unknown as VueloRow[];

    // VUELOS COMPARTIDOS (multi-avión, 17-ago-2026): tramos volados por ESTE
    // avión dentro de vuelos cuyo avión principal es OTRO. El vuelo aparece
    // en AMBOS balances — cada avión con SUS tramos, horas y gastos. Regla B
    // del cliente (28-ago tarde): la VENTA DEL AVIÓN (y sus cobros, por
    // cobrar y horas cobradas) se REPARTE entre los aviones por tramo con
    // `participacionPorAeronave` (fuente única; Σ partes == venta exacta) —
    // cada fila lleva SU parte y la ruta dice el porcentaje. (No aplica a
    // EXTERNOS: no hay avión de flota que vuele tramos ajenos.)
    const idsPropios = new Set(vuelos.map((v) => v.id));
    const { data: escalasAjenas, error: eaErr } = modoExternos
      ? { data: [], error: null }
      : await sb
          .from('escala')
          // !inner + filtro de fecha del vuelo: acotado al periodo desde la BD
          // (sin esto, el histórico completo del avión acabaría truncado por el
          // cap de 1000 filas de PostgREST y se perderían compartidos en silencio).
          .select(`vuelo_id, ${embVuelo}`)
          .eq('aeronave_id', aircraftId)
          .is('cancelada_at', null)
          .gte(colDineroEmb, `${desde}T00:00:00-05:00`)
          .lte(colDineroEmb, `${hasta}T23:59:59-05:00`);
    if (eaErr) throw new Error(eaErr.message);
    const idsCompartidos = [
      ...new Set(
        (escalasAjenas ?? [])
          .map((e) => e.vuelo_id as string)
          .filter((id) => !idsPropios.has(id)),
      ),
    ];
    if (idsCompartidos.length) {
      const { data: compartidos, error: compErr } = await sb
        .from('vuelo')
        .select(vueloCols)
        .in('id', idsCompartidos)
        .gte(colDinero, `${desde}T00:00:00-05:00`)
        .lte(colDinero, `${hasta}T23:59:59-05:00`);
      if (compErr) throw new Error(compErr.message);
      vuelos.push(...((compartidos ?? []) as unknown as VueloRow[]));
      vuelos.sort((a, b) =>
        String(a.fecha_vuelo ?? '').localeCompare(String(b.fecha_vuelo ?? '')),
      );
    }
    // TRAMO CANCELADO de este avión en un vuelo AJENO con GASTOS ligados
    // (verificación 28-ago): `escalasAjenas` filtra `cancelada_at null`, así
    // que si el único tramo de este avión se canceló el vuelo no entraba a
    // este libro — pero un gasto ligado a ese tramo ES de este avión
    // (contrato de `avionDelGasto`) y el reparto y el Libro Dinero sí lo
    // cargan aquí: el libro del avión lo perdía en silencio. Segunda
    // consulta: tramos cancelados de este avión en el periodo → gastos
    // ligados a ellos → vuelos. Esos vuelos entran con factor 0 (sin venta,
    // cobros ni horas: el tramo no voló) y su fila solo carga esos gastos
    // ("· TRAMO CANCELADO (solo gastos)"); sin gastos, el vuelo no entra
    // (ninguna fila vacía en el general).
    const vuelosSoloGastosCancelados = new Set<string>();
    if (!modoExternos) {
      const { data: escCanceladas, error: ecErr } = await sb
        .from('escala')
        .select(`id, vuelo_id, ${embVuelo}`)
        .eq('aeronave_id', aircraftId)
        .not('cancelada_at', 'is', null)
        .gte(colDineroEmb, `${desde}T00:00:00-05:00`)
        .lte(colDineroEmb, `${hasta}T23:59:59-05:00`);
      if (ecErr) throw new Error(ecErr.message);
      const yaEnLibro = new Set([...idsPropios, ...idsCompartidos]);
      const vueloDeEscala = new Map<string, string>();
      for (const e of escCanceladas ?? []) {
        const vid = e.vuelo_id as string;
        if (!yaEnLibro.has(vid)) vueloDeEscala.set(e.id as string, vid);
      }
      if (vueloDeEscala.size > 0) {
        const { data: gastosTramo, error: gtErr } = await sb
          .from('gasto')
          .select('escala_id')
          .in('escala_id', [...vueloDeEscala.keys()]);
        if (gtErr) throw new Error(gtErr.message);
        for (const g of gastosTramo ?? []) {
          const vid = vueloDeEscala.get(g.escala_id as string);
          if (vid) vuelosSoloGastosCancelados.add(vid);
        }
      }
      if (vuelosSoloGastosCancelados.size > 0) {
        const { data: conGastos, error: cgErr } = await sb
          .from('vuelo')
          .select(vueloCols)
          .in('id', [...vuelosSoloGastosCancelados])
          .gte(colDinero, `${desde}T00:00:00-05:00`)
          .lte(colDinero, `${hasta}T23:59:59-05:00`);
        if (cgErr) throw new Error(cgErr.message);
        vuelos.push(...((conGastos ?? []) as unknown as VueloRow[]));
        vuelos.sort((a, b) =>
          String(a.fecha_vuelo ?? '').localeCompare(
            String(b.fecha_vuelo ?? ''),
          ),
        );
      }
    }
    // FILAS SOMBRA (invariante 89): vuelos que VOLARON en el periodo (propios,
    // compartidos o externos) pero un cierre difirió FUERA de él. Solo
    // aportan horas: no se leen sus cobros, gastos ni factura.
    const sombraIds = contable
      ? await this.vuelosSombraDelLibro(aircraftId, desde, hasta, vuelos)
      : new Set<string>();
    const vueloIds = vuelos.map((v) => v.id);
    const vueloIdsDinero = vueloIds.filter((id) => !sombraIds.has(id));

    // TUA de oficina (13-oct-2026, invariante 66): SOLO la consulta de gastos
    // de vuelos la lee (es la única que separa TUA en la fila del vuelo).
    const colTua = colTuaIncluida(await tuaIncluidaDisponible(sb));
    // Tacómetro omitido (invariante 79): columnas solo con la migración.
    const colsOmitido = colsTacoOmitido(await tacoOmitidoDisponible(sb));
    // Marca «Pago de AFAC» (invariante 90): solo con la migración; la leen
    // las dos lecturas que alimentan la hoja «permisos» (GAS nunca se marca;
    // los repartos tampoco: PERMISO no es repartible).
    const colAfac = colPagoAfac(await afacRealDisponible(sb));
    const vacio = { data: [], error: null } as const;
    const [
      escalasRes,
      cobrosRes,
      gastosVueloRes,
      gastosAvionRes,
      gastosGasRes,
      sociosRes,
      facturaPorVuelo,
      consecutivosCliente,
    ] = await Promise.all([
      vueloIds.length
        ? sb
            .from('escala')
            .select(
              `id, vuelo_id, orden, origen_iata, destino_iata, taco_salida, taco_llegada, aeronave_id, cancelada_at, solo_operativa, es_ferry, fecha_salida_plan, taco_salida_obs, taco_llegada_obs, taco_obs_updated_by, taco_obs_updated_at${colsOmitido}` as 'id, vuelo_id, orden, origen_iata, destino_iata, taco_salida, taco_llegada, aeronave_id, cancelada_at, solo_operativa, es_ferry, fecha_salida_plan, taco_salida_obs, taco_llegada_obs, taco_obs_updated_by, taco_obs_updated_at',
            )
            .in('vuelo_id', vueloIds)
            // Tramos cancelados INCLUIDOS (verificación 28-ago): el mapa
            // escala→avión de `avionDelGasto` los necesita (un gasto ligado
            // a un tramo cancelado sigue siendo de ese avión) y
            // `participacionPorAeronave` los excluye por su cuenta. Ruta,
            // orden, horas, tacos y recotizar filtran `cancelada_at == null`
            // localmente (comportamiento previo intacto).
            .order('orden', { ascending: true })
        : Promise.resolve(vacio),
      // Cobros con el nombre de quien registró (embed en la MISMA
      // consulta; si PostgREST no resuelve el embed, `leerCobrosDelLibro`
      // repite SIN él y resuelve los nombres en lote: un nombre jamás tumba
      // el libro).
      vueloIdsDinero.length
        ? this.leerCobrosDelLibro(vueloIdsDinero, matricula)
        : Promise.resolve(vacio),
      vueloIdsDinero.length
        ? sb
            .from('gasto')
            .select(
              `id, vuelo_id, escala_id, categoria, monto, propina, moneda, tc_gasto, litros, fecha_gasto, notas, lugar, medio_pago, tarjeta_terminacion, aeronave_id, inventario_movimiento_id, valor_ia_extraido${colTua}${colAfac}, es_pago_operador_externo, created_at, proveedor:proveedor_id(nombre)`,
            )
            .in('vuelo_id', vueloIdsDinero)
            .order('fecha_gasto', { ascending: true })
        : Promise.resolve(vacio),
      // Gastos del avión SIN vuelo en el periodo (fecha_gasto es DATE:
      // comparación de días, sin componente horaria). EXTERNOS no tiene
      // avión: nada que leer (los gastos sin vuelo son de la empresa).
      aircraftId != null
        ? sb
            .from('gasto')
            .select(
              `id, vuelo_id, escala_id, categoria, monto, propina, moneda, tc_gasto, litros, fecha_gasto, notas, lugar, medio_pago, tarjeta_terminacion, aeronave_id, inventario_movimiento_id, valor_ia_extraido${colAfac}, proveedor:proveedor_id(nombre)`,
            )
            .eq('aeronave_id', aircraftId)
            .is('vuelo_id', null)
            .gte('fecha_gasto', desde)
            .lte('fecha_gasto', hasta)
            .order('fecha_gasto', { ascending: true })
        : Promise.resolve(vacio),
      // COMBUSTIBLE del MES (regla 26-ago-2026): el gas se controla POR
      // AVIÓN + fecha_gasto, con o sin vuelo. Verificación 28-ago: el avión
      // de cada carga se resuelve con la FUENTE ÚNICA `avionDelGasto`
      // (escala → gasto → vuelo, con herencia), igual que el resto de los
      // lectores (fila del vuelo, reparto a socios, Libro Dinero) — el
      // filtro crudo por aeronave_id mandaba una carga del tramo del OTRO
      // avión al libro del principal (los flujos de captura sellan el
      // principal). Por eso se traen TODAS las cargas del periodo (eje
      // fecha_gasto) con el avión crudo del tramo y del vuelo embebidos, y
      // abajo (hoja "combustible") se quedan las que resuelven a ESTE avión:
      // Σ de las hojas de la flota == Σ de las cargas del mes, cada una en
      // un solo libro. Cargas de vuelos FUERA del periodo del libro (vuelo
      // de julio, carga en agosto) se resuelven con esos embebidos — sin
      // otra consulta. Ya no se persigue la asignación por vuelo (el
      // vuelo_id del gasto queda informativo).
      // EXTERNOS (verificación 28-ago): el GAS de sus vuelos SIN avión
      // sellado (aeronave_id null) SIGUE AL VUELO como el resto de sus
      // gastos — hoja "combustible" de este libro (antes caía a "gas sin
      // avión" del general y al pre-cierre, que bloqueaba el mes por un
      // externo). Con avión de flota sellado ya vive en la hoja de ESE
      // avión: no se duplica. Sin filtro de fecha_gasto a propósito: el
      // externo vive en el EXTERNOS del mes de su fecha_vuelo y los avisos
      // de "gas sin avión" (eje fecha_gasto) lo excluyen — con eje
      // fecha_gasto una carga de otro mes no caería en ningún libro.
      aircraftId != null
        ? sb
            .from('gasto')
            .select(
              'id, vuelo_id, escala_id, categoria, monto, propina, moneda, tc_gasto, litros, fecha_gasto, notas, lugar, medio_pago, tarjeta_terminacion, aeronave_id, valor_ia_extraido, proveedor:proveedor_id(nombre), escala:escala_id(aeronave_id), vuelo:vuelo_id(aeronave_id, es_externo)',
            )
            .eq('categoria', 'GAS')
            .gte('fecha_gasto', desde)
            .lte('fecha_gasto', hasta)
            .order('fecha_gasto', { ascending: true })
        : vueloIdsDinero.length
          ? sb
              .from('gasto')
              .select(
                'id, vuelo_id, escala_id, categoria, monto, propina, moneda, tc_gasto, litros, fecha_gasto, notas, lugar, medio_pago, tarjeta_terminacion, aeronave_id, valor_ia_extraido, proveedor:proveedor_id(nombre)',
              )
              .in('vuelo_id', vueloIdsDinero)
              .is('aeronave_id', null)
              .eq('categoria', 'GAS')
              .order('fecha_gasto', { ascending: true })
          : Promise.resolve(vacio),
      aircraftId != null
        ? sb
            .from('aeronave_socio')
            .select(
              // `es_empresa` (6-oct-2026): la propia empresa como socia —
              // alimenta el bloque «VUELATOUR (empresa)» del general.
              'socio_id, porcentaje, vigente_desde, vigente_hasta, descontar_reserva_overhaul, usuario:socio_id(nombre, es_empresa)',
            )
            .eq('aeronave_id', aircraftId)
        : Promise.resolve(vacio),
      // Columna «FACTURA VUELATOUR» de la hoja principal (30-sep-2026):
      // FUENTE ÚNICA `etiquetasFacturaDeVuelos` (CFDI vivo → facturas
      // EMITIDAS vigentes → folio tecleado → estatus → desde el 13-oct-2026
      // «Pendiente de factura» / «No lleva factura» por los cobros, vacío =
      // sin cobros; invariante 60), en lote y con el memo del general. Un
      // fallo de lectura (también el de `cobro_vuelo`) tumba el libro como
      // cualquier otro: jamás un Excel con la columna vacía en silencio.
      this.etiquetasFacturaMemo(vueloIdsDinero, memoFactura).catch(
        (e: unknown): never => {
          throw new Error(
            `Balance ${matricula}: fallo al leer facturas: ${
              e instanceof Error ? e.message : String(e)
            }`,
          );
        },
      ),
      // CONSECUTIVO del vuelo por cliente (23-oct-2026, invariante 106): la
      // columna CONSECUTIVO de la hoja maestra. Best-effort y todo o nada:
      // sin migración o con un fallo, Map vacío ⇒ `consecutivo_cliente: null`
      // en cada fila (jamás tumba el libro).
      consecutivosClienteDeVuelos(sb, vueloIds),
    ]);
    // Un query fallido NO degrada a "sin datos": un balance sin cobros o sin
    // gastos de un mes real es una mentira numérica silenciosa.
    for (const [nombre, res] of [
      ['escalas', escalasRes],
      ['cobros', cobrosRes],
      ['gastos de vuelos', gastosVueloRes],
      ['gastos del avión', gastosAvionRes],
      ['combustible', gastosGasRes],
      ['socios', sociosRes],
    ] as const) {
      if (res.error) {
        throw new Error(
          `Balance ${matricula}: fallo al leer ${nombre}: ${res.error.message}`,
        );
      }
    }

    const escalas = (escalasRes.data ?? []) as unknown as EscalaRow[];
    // Autores de las observaciones de taco (una sola consulta de nombres).
    const obsAutores = new Map<string, string>();
    {
      const ids = [
        ...new Set(
          escalas
            .map((e) => e.taco_obs_updated_by)
            .filter((x): x is string => !!x),
        ),
      ];
      if (ids.length > 0) {
        const { data: usuarios } = await sb
          .from('usuario')
          .select('id, nombre')
          .in('id', ids);
        for (const u of usuarios ?? []) {
          obsAutores.set(u.id as string, (u.nombre as string) ?? 'equipo');
        }
      }
    }
    // Quién omitió cada tacómetro (invariante 79): en lote y TOLERANTE
    // (`fetchNombresUsuarios` nunca lanza: un nombre jamás tumba el libro).
    // Sin omitidos ⇒ ninguna consulta.
    const nombresOmitio = await fetchNombresUsuarios(
      sb,
      idsOmitidoPor(escalas.filter((e) => e.cancelada_at == null)),
    );
    const cobros = (cobrosRes.data ?? []) as unknown as CobroRow[];
    const gastosVuelo = (gastosVueloRes.data ?? []) as unknown as GastoRow[];
    const gastosAvionCrudos = (gastosAvionRes.data ??
      []) as unknown as GastoRow[];
    // Cargas del mes de TODA la flota (modo avión) o del libro EXTERNOS; el
    // filtro por avión (`avionDelGasto`) se aplica abajo, con el mapa de
    // escalas del libro ya armado (hoja "combustible").
    const gastosGasMes = (gastosGasRes.data ?? []) as unknown as GastoRow[];

    // ===== REPARTO MANUAL (gasto_reparto, 26-ago-2026) =====
    // Regla única (misma que el reparto a socios): el reparto GANA sobre
    // aeronave_id. (1) Un gasto de ESTE avión que fue repartido se EXCLUYE
    // (sus parciales mandan); (2) los PARCIALES hacia este avión entran como
    // filas sintéticas con el monto parcial y la moneda/TC del padre — un
    // gasto SIN avión repartido hacia acá no entraba con el filtro crudo.
    // El remanente no se carga a nadie (gasto de la EMPRESA VuelaTour).
    // EXTERNOS no recibe reparto (no es un avión).
    const repartosHaciaAvionRes =
      aircraftId != null
        ? await sb
            .from('gasto_reparto')
            .select(
              'aeronave_id, monto, gasto:gasto_id!inner(id, vuelo_id, escala_id, categoria, monto, propina, moneda, tc_gasto, litros, fecha_gasto, notas, lugar, medio_pago, tarjeta_terminacion, aeronave_id, valor_ia_extraido, proveedor:proveedor_id(nombre))',
            )
            .eq('aeronave_id', aircraftId)
            // Sin filtro `gasto.vuelo_id is null` desde el 11-sep-2026: un
            // gasto de categoría de EMPRESA con vuelo ya NO vive en la fila
            // del vuelo, así que su parcial repartido a este avión debe
            // llegar aquí o el dinero restaría CERO veces. El filtro local
            // de abajo cuida lo demás (un INDIRECTO con vuelo ya vive en la
            // hoja "Gastos Indirectos" por `gastosVueloDelAvion`: contarlo
            // aquí también sería doble).
            .gte('gasto.fecha_gasto', desde)
            .lte('gasto.fecha_gasto', hasta)
        : vacio;
    if (repartosHaciaAvionRes.error) {
      throw new Error(
        `Balance ${matricula}: fallo al leer repartos: ${repartosHaciaAvionRes.error.message}`,
      );
    }
    const repartidosIds = await fetchRepartos(
      sb,
      gastosAvionCrudos.map((g) => g.id ?? '').filter(Boolean),
    );
    const parcialesAvion: GastoRow[] = (
      (repartosHaciaAvionRes.data ?? []) as Array<Record<string, unknown>>
    )
      .filter((r) => {
        const padre = (Array.isArray(r.gasto)
          ? r.gasto[0]
          : r.gasto) as unknown as GastoRow | undefined;
        if (!padre) return false;
        // Gasto SIN vuelo: el caso de siempre. CON vuelo: solo las
        // categorías de EMPRESA (11-sep-2026) — las demás ya restan en la
        // fila del vuelo o en las hojas por `gastosVueloDelAvion`. Regla
        // ÚNICA `parcialEntraAlAvion` (hojas-balance.util, invariante 72).
        return parcialEntraAlAvion(padre);
      })
      .map((r) => {
        const padre = (Array.isArray(r.gasto)
          ? r.gasto[0]
          : r.gasto) as unknown as GastoRow;
        const nota = (padre.notas ?? '').split('\n')[0].trim();
        return {
          ...padre,
          aeronave_id: aircraftId,
          monto: Number(r.monto),
          notas: [
            nota || null,
            `reparto manual: $${Number(r.monto).toLocaleString('es-MX', {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            })} de $${Number(padre.monto).toLocaleString('es-MX', {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            })} ${padre.moneda ?? 'MXN'}`,
          ]
            .filter(Boolean)
            .join(' · '),
          es_reparto_parcial: true,
        };
      });
    const gastosAvion: GastoRow[] = [
      ...gastosAvionCrudos.filter((g) => !g.id || !repartidosIds.has(g.id)),
      ...parcialesAvion,
    ];
    const sociosAll = (sociosRes.data ?? []) as unknown as SocioRow[];

    // Nombres de clientes (columna CLAVE del Excel) + bandera de cliente
    // INTERNO (reposicionamiento/demostración/servicio): venta $0 esperada,
    // sin regaños de cobranza — la fila sí se queda (costos reales del avión).
    const clienteIds = [
      ...new Set(vuelos.map((v) => v.cliente_id).filter(Boolean)),
    ] as string[];
    const clientePorId = new Map<string, string>();
    const clientesInternos = new Set<string>();
    if (clienteIds.length) {
      const { data: cls, error: clsErr } = await sb
        .from('cliente')
        .select('id, nombre, es_interno')
        .in('id', clienteIds);
      if (clsErr) throw new Error(clsErr.message);
      for (const c of cls ?? []) {
        clientePorId.set(c.id as string, c.nombre as string);
        if (c.es_interno === true) clientesInternos.add(c.id as string);
      }
    }

    const escalasPorVuelo = new Map<string, EscalaRow[]>();
    for (const e of escalas) {
      const list = escalasPorVuelo.get(e.vuelo_id) ?? [];
      list.push(e);
      escalasPorVuelo.set(e.vuelo_id, list);
    }

    // Orden CRONOLÓGICO de las filas (caso #136/#105/#138, 18-ago-2026): con
    // varios vuelos el mismo día, fecha_vuelo trae la hora del tramo 1 del
    // VUELO — en una fila COMPARTIDA esa es la hora del OTRO avión y la
    // cadena de tacómetros sale desordenada. La fila se ordena por la salida
    // PLANEADA más temprana de los tramos de ESTE avión (herencia incluida);
    // sin tramos propios con plan cae a fecha_vuelo, y el folio desempata.
    const ordenTsPorVuelo = new Map<string, number>();
    for (const v of vuelos) {
      const planes = (escalasPorVuelo.get(v.id) ?? [])
        // Tramos cancelados fuera del orden (como siempre).
        .filter((e) => e.cancelada_at == null)
        .filter((e) => (e.aeronave_id ?? v.aeronave_id) === aircraftId)
        .map((e) => Date.parse(e.fecha_salida_plan ?? ''))
        .filter((t) => Number.isFinite(t));
      const respaldo = Date.parse(v.fecha_vuelo ?? '');
      ordenTsPorVuelo.set(
        v.id,
        planes.length
          ? Math.min(...planes)
          : Number.isFinite(respaldo)
            ? respaldo
            : 0,
      );
    }
    vuelos.sort(
      (a, b) =>
        (ordenTsPorVuelo.get(a.id) ?? 0) - (ordenTsPorVuelo.get(b.id) ?? 0) ||
        (a.folio ?? 0) - (b.folio ?? 0),
    );

    // Matrículas para los avisos de vuelos multi-avión (fila compartida y
    // "tramos también en X") y, en EXTERNOS, para señalar en la nota de la
    // celda el avión de flota al que se selló un gasto del vuelo ajeno.
    const matriculaPorAvion = new Map<string, string>(
      aircraftId != null ? [[aircraftId, matricula]] : [],
    );
    const otrosAvionIds = [
      ...new Set([
        ...vuelos.map((v) => v.aeronave_id),
        ...escalas.map((e) => e.aeronave_id),
        ...(modoExternos ? gastosVuelo.map((g) => g.aeronave_id) : []),
      ]),
    ].filter((id): id is string => id != null && !matriculaPorAvion.has(id));
    if (otrosAvionIds.length) {
      const { data: avs, error: avsErr } = await sb
        .from('aeronave')
        .select('id, matricula')
        .in('id', otrosAvionIds);
      if (avsErr) throw new Error(avsErr.message);
      for (const a of avs ?? [])
        matriculaPorAvion.set(a.id as string, a.matricula as string);
    }
    const cobrosPorVuelo = new Map<string, CobroRow[]>();
    for (const c of cobros) {
      const list = cobrosPorVuelo.get(c.vuelo_id) ?? [];
      list.push(c);
      cobrosPorVuelo.set(c.vuelo_id, list);
    }
    const gastosPorVuelo = new Map<string, GastoRow[]>();
    for (const g of gastosVuelo) {
      if (!g.vuelo_id) continue;
      const list = gastosPorVuelo.get(g.vuelo_id) ?? [];
      list.push(g);
      gastosPorVuelo.set(g.vuelo_id, list);
    }

    // ===== PASO 0: TC OFICIAL de respaldo (pedido 27-ago) =====
    // Vuelo sin TC capturado en la cotización: se usa el TC oficial de
    // referencia (open.er-api / BCE) del día de la COTIZACIÓN
    // (fecha_solicitud; si no, el del vuelo). La fila queda MARCADA
    // (tc_venta_oficial + fuente + día del dato) y el Excel la pinta.
    // MISMA cadena que "Otros movimientos" del general (tcOficialPorVuelos).
    const tcOficialPorVuelo = await this.tcOficialPorVuelos(
      vuelos.filter((v) => !sombraIds.has(v.id)),
      memoTc,
    );

    // ===== PASO 1: TC de costos (Z) por vuelo =====
    // Promedio simple de tc_gasto de los gastos MXN del vuelo con TC (el TC
    // del día realmente registrado); fallback el TC de venta (K); sino null.
    // El pago al vendedor (las DOS categorías: «(VuelaTour)», invariante 31,
    // y «(avión)», invariante 61) NO pesa en Z: no es costo genérico del
    // avión, y su TC (capturado días o semanas después del vuelo) movía la
    // ganancia USD, el costo/hr y el TC promedio de TODO el libro del avión.
    // Sin gastos de esas categorías, Z es idéntico al 0.0.38.
    const zPorVuelo = new Map<string, number | null>();
    for (const v of vuelos) {
      const tcs = (gastosPorVuelo.get(v.id) ?? [])
        .filter(
          (g) => g.moneda === 'MXN' && !categoriaEsPagoVendedor(g.categoria),
        )
        .map((g) => pos(g.tc_gasto))
        .filter((x): x is number => x != null);
      const z = tcs.length
        ? tcs.reduce((a, b) => a + b, 0) / tcs.length
        : (pos(v.tc_usd_mxn) ?? tcOficialPorVuelo.get(v.id)?.tc ?? null);
      zPorVuelo.set(v.id, z);
    }
    // Las filas SOMBRA (invariante 89) no tienen dinero: su T.C. no entra al
    // promedio de las hojas.
    const zs = [...zPorVuelo.entries()]
      .filter(([id]) => !sombraIds.has(id))
      .map(([, z]) => z)
      .filter((z): z is number => z != null);
    const tcPromedio = zs.length
      ? zs.reduce((a, b) => a + b, 0) / zs.length
      : null;

    const permisoAfacUsdHr = pos(avion.permiso_afac_usd_hr);
    const pendientes: string[] = [];
    // «15/10/2026» (día Cancún; invariante 120) para la etiqueta del vuelo.
    const diaVuelo = (iso: string): string => {
      const dia = diaCancun(iso);
      return dia ? diaDDMMAAAA(dia) : 'sin fecha';
    };

    // ===== T.C. OFICIAL por día del gasto (19-oct-2026, API 0.0.98,
    // invariante 96) =====
    // La columna «USD (informativo)» convierte cada gasto en pesos con su
    // `tc_gasto` o, sin él, con el T.C. oficial del día en que se pagó: el
    // MISMO criterio del reparto a socios (`profit-sharing.service#toUsd`).
    // Los PESOS del balance no cambian (siguen con la cascada de siempre).
    const diaGasto = (g: GastoRow): string | null =>
      typeof g.fecha_gasto === 'string' && g.fecha_gasto
        ? g.fecha_gasto.slice(0, 10)
        : null;
    // Días de los gastos SIN `tc_gasto` en CUALQUIER moneda (20-oct-2026,
    // invariante 99): los MXN lo piden para su USD informativo (regla B) y
    // los USD para sus PESOS en las hojas (`tcMxnDeGastoUsd`, abajo), con el
    // MISMO oficial del día que usa el reparto (`toMxn`).
    const diasGastosSinTc = new Set<string>();
    for (const g of [...gastosVuelo, ...gastosAvion, ...gastosGasMes]) {
      if (pos(g.tc_gasto) != null) continue;
      const dia = diaGasto(g);
      if (dia) diasGastosSinTc.add(dia);
    }
    const oficialPorDiaGasto = await this.tcOficialDeDias(
      [...diasGastosSinTc],
      memoTc,
    );
    // Con qué T.C. pasa a DÓLARES un gasto en pesos (fuente única de la
    // columna USD informativo y de las partes cargadas de los reembolsos
    // ligados): `tc_gasto` → oficial de su día → el respaldo que recibe
    // (Z del vuelo o T.C. de las hojas). `null` = sin ningún T.C.
    const tcUsdDeGastoMxn = (
      g: GastoRow,
      respaldo: number | null,
      lugarRespaldo: string,
    ): { tc: number; lugar: string } | null => {
      const propio = pos(g.tc_gasto);
      if (propio != null) return { tc: propio, lugar: 'T.C. propio del gasto' };
      const dia = diaGasto(g);
      const det = dia ? oficialPorDiaGasto.get(dia) : undefined;
      if (det != null)
        return { tc: det.tc, lugar: `T.C. oficial del ${det.fecha_dato}` };
      if (respaldo != null && respaldo > 0)
        return { tc: respaldo, lugar: lugarRespaldo };
      return null;
    };

    // ===== PASO 2: fila por vuelo =====
    const filasVuelo: BalanceAvionVueloPayload[] = [];
    const anValues: number[] = []; // costo hr USD (AN) para el promedio
    // INGRESO DE VUELATOUR (regla del cliente, 28-ago-2026): TUAS + extras
    // + pernocta + comisión del vendedor cobrados + su IVA quedan FUERA de
    // la venta de cada fila (particionIngresoVuelo, fuente única). Este
    // acumulado es lo EXCLUIDO: Σ filas.total_usd + otros_ingresos_usd ==
    // Σ monto_total_usd de los vuelos propios con precio NO cancelados
    // (regla 28-ago tarde: en un CANCELADO la venta es lo realmente
    // cobrado, sin partición — aporta 0 aquí). En vuelos MULTI-AVIÓN
    // (regla B) la identidad cierra entre los libros (la venta se reparte
    // por tramo; la parte de VuelaTour solo la informa el avión que
    // reporta — `avionQueReporta`). Vive
    // en la pestaña "Otros movimientos" del Balance general; aquí solo se
    // informa al pie (no suma en columnas).
    let otrosIngresosPeriodoUsd = 0;
    // COMISIONES DEL AVIÓN EN USD (7-oct-2026, API 0.0.66) para
    // `balance.comisiones_usd`: Σ por fila de `comisionesDelVuelo(...)
    // .total_usd` — la MISMA cifra por vuelo que el reparto a socios
    // (`ingresos.comisiones_venta_usd`), de las filas cuya ganancia USD sí
    // restó comisiones. La cascada del GENERAL la vuelve a sumar arriba
    // («antes de comisiones») porque su hoja de vuelos ya no pinta la columna.
    let comisionesUsdPeriodo = 0;
    // Aeropuerto de cada gasto de OPERACIÓN (nota "Op CUN $x · Op MHL $y"
    // como el libro manual del cliente, 28-ago): se resuelve por `lugar`,
    // por el tramo (escala_id → destino) o por el texto de la nota/proveedor
    // contra el catálogo (IATA, ciudad, nombre) de los aeropuertos de la ruta.
    const { data: catAeropuertos } = await sb
      .from('aeropuerto')
      .select('iata, nombre, ciudad');
    const aeropuertoPorIata = new Map<
      string,
      { iata: string; tokens: string[] }
    >();
    const normalizar = (t: unknown): string =>
      (typeof t === 'string' ? t : '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();
    for (const a of (catAeropuertos ?? []) as Array<{
      iata: string;
      nombre: string | null;
      ciudad: string | null;
    }>) {
      const iata = String(a.iata ?? '').toUpperCase();
      if (!iata) continue;
      const tokens = [normalizar(a.ciudad), normalizar(a.nombre)]
        .map((x) => x.trim())
        .filter((x) => x.length >= 4);
      aeropuertoPorIata.set(iata, { iata, tokens });
    }
    // Mapa escala → fila, CON tramos cancelados (contrato de `avionDelGasto`:
    // un gasto ligado a un tramo cancelado sigue siendo de ese avión).
    const escalaPorId = new Map<string, EscalaRow>();
    for (const list of escalasPorVuelo.values())
      for (const e of list) escalaPorId.set(e.id, e);

    for (const v of vuelos) {
      // FILA SOMBRA (invariante 89): se arma como cualquier fila (horas,
      // tacos y ruta reales; sin cobros ni gastos leídos) y al final se le
      // vacía el dinero; sus acumulados y pendientes de dinero se DESHACEN
      // aquí (no aportan al libro del mes de origen).
      const snapSombra = sombraIds.has(v.id)
        ? {
            an: anValues.length,
            oi: otrosIngresosPeriodoUsd,
            cu: comisionesUsdPeriodo,
            pend: pendientes.length,
          }
        : null;
      // TODOS los tramos (cancelados incluidos): solo para la participación
      // (el util filtra) y para saber qué aviones tocó el vuelo (gastos).
      const vEscalasTodas = escalasPorVuelo.get(v.id) ?? [];
      // Tramos ACTIVOS: ruta, horas, tacos, recotizar (como siempre).
      const vEscalas = vEscalasTodas.filter((e) => e.cancelada_at == null);
      const esExterno = v.es_externo === true;
      // Fila COMPARTIDA: este avión voló tramos de un vuelo cuyo principal
      // es OTRO avión. (Nunca en EXTERNOS.)
      const esCompartido = !modoExternos && v.aeronave_id !== aircraftId;
      // Vuelo ajeno cuyo ÚNICO tramo de este avión se CANCELÓ y que entra al
      // libro solo por los gastos ligados a ese tramo (ver la consulta de
      // arriba): factor 0 (sin venta/cobros/horas), la fila solo carga
      // esos gastos y no se regaña por tacómetros.
      const soloGastosCancelado = vuelosSoloGastosCancelados.has(v.id);
      // ===== PARTICIPACIÓN POR AVIÓN (regla B del cliente, 28-ago tarde) =====
      // Fuente única `participacionPorAeronave`: en vuelos multi-avión la
      // VENTA DEL AVIÓN y lo que deriva de ella (IVA, horas cobradas, cobros,
      // por cobrar, retenido en cancelados) se reparte en partes iguales por
      // tramo VENDIDO entre los aviones (los tramos operativos — ferry /
      // posicionamiento — no venden); `factor` es la fracción de ESTE avión
      // (1 en vuelos de un solo avión; 0 si no participa). Los GASTOS no se
      // reparten (van al avión del tramo, `avionDelGasto`) y la parte de
      // VuelaTour no es de ningún avión (se informa una vez, en la fila del
      // avión que REPORTA — ver `reporta`).
      // EXTERNOS y vuelos es_externo: sin reparto (no hay avión de flota) —
      // factor 1 en la fila del principal, 0 en una compartida (como antes).
      const part: ParticipacionAeronave | null =
        modoExternos || esExterno
          ? null
          : participacionPorAeronave(v, vEscalasTodas);
      const factor =
        part != null ? factorDe(part, aircraftId) : esCompartido ? 0 : 1;
      const multiAvion = part?.multi_avion === true;
      // ¿Esta fila lleva (una parte de) la venta del avión?
      const conParte = factor > 0;
      // ¿Esta fila REPORTA la parte de VuelaTour (otros ingresos) y los
      // avisos de cotización/cobranza del vuelo? Fuente única
      // `avionQueReporta` (verificación 28-ago): el principal si participa;
      // si su único tramo se canceló y el regreso lo voló otro avión
      // (factor 0 en el principal), el primer avión participante — así la
      // parte de VuelaTour no desaparece de todos los libros y el principal
      // no grita "sin cotización"/"sin cobros" por una venta que no es suya.
      // En vuelos de un solo avión sigue siendo el principal; EXTERNOS y
      // es_externo (sin participación): la fila del principal, como antes.
      const reporta =
        part != null ? avionQueReporta(part) === aircraftId : !esCompartido;
      // Parte de ESTE avión de un monto del VUELO (USD, MXN u horas): en
      // multi-avión, centavos por residuo mayor (`repartirUsd`) — Σ partes
      // entre los libros == monto exacto. JAMÁS monto × factor redondeado
      // por separado en cada avión (descuadra centavos entre libros). Sin
      // reparto (un solo avión): el monto tal cual (cero cambio numérico
      // respecto al libro de siempre; 0 si este avión no participa).
      const parteAvion = (monto: number): number =>
        part == null || !part.multi_avion
          ? factor > 0
            ? monto
            : 0
          : (repartirUsd(monto, part).get(aircraftId as string) ?? 0);
      // Cobros del vuelo: TODAS las filas los leen (la compartida reparte su
      // parte; antes iban vacíos porque la venta vivía solo en el principal).
      const vCobros = cobrosPorVuelo.get(v.id) ?? [];
      // Gastos del avión del TRAMO: en vuelos multi-avión cada balance carga
      // SOLO los gastos de su avión — fuente única `avionDelGasto` (misma
      // prioridad en balance, reparto y Libro Dinero): avión de la ESCALA
      // del gasto con herencia (los flujos de captura suelen sellar el avión
      // PRINCIPAL aunque el gasto sea del tramo del otro — la escala no
      // miente) → gasto.aeronave_id → avión del vuelo.
      // EXTERNOS: TODOS los gastos del vuelo, con o sin aeronave_id — el
      // libro de un avión solo lee gastos de SUS vuelos y los sin vuelo de
      // su fecha, así que un gasto de un vuelo ajeno sellado a un avión de
      // flota no vive en ningún otro lado (la nota dice la matrícula).
      const avionDelGastoV = (g: GastoRow): string | null =>
        avionDelGasto(g, escalaPorId, v.aeronave_id);
      const vGastos = modoExternos
        ? (gastosPorVuelo.get(v.id) ?? [])
        : (gastosPorVuelo.get(v.id) ?? []).filter(
            (g) => avionDelGastoV(g) === aircraftId,
          );
      const z = zPorVuelo.get(v.id) ?? null;
      // Vuelo CANCELADO (regla del cliente 28-ago, tarde): puede tener
      // dinero REAL — cobros que NO se reembolsan (cargo por cancelación /
      // anticipo retenido) y gastos (se voló a recoger a la gente,
      // cancelaron y regresó ferry). Su VENTA es lo realmente cobrado
      // (100 % del avión, sin partición: TUAS/extras nunca se pagaron) y
      // nada queda "por cobrar"; los costos se listan como en cualquier
      // vuelo. Antes la fila tomaba la VENTA de la cotización como si se
      // hubiera volado y mostraba "por cobrar" contra ese total — falso.
      const cancelado = v.estado === 'CANCELADO';
      const operadorExterno =
        typeof v.operador_externo === 'string' && v.operador_externo.trim()
          ? v.operador_externo.trim()
          : null;

      // Ruta operativa: concatenación de escalas; fallback origen→destino.
      const codigos = vEscalas.length
        ? [
            vEscalas[0].origen_iata ?? '?',
            ...vEscalas.map((e) => e.destino_iata ?? '?'),
          ]
        : [v.origen_iata ?? '?', v.destino_iata ?? '?'];
      // Aviso multi-avión en la RUTA (regla B): cada fila dice su porcentaje
      // de la venta del avión, con quién la comparte y el peso del reparto.
      // Los "otros" aviones salen de la participación (herencia incluida:
      // un tramo sin avión propio es del principal); sin participación
      // (es_externo) se cae a los aviones explícitos de los tramos.
      const otrosAvionIdsFila = part
        ? [...part.factores.keys()].filter((id) => id !== aircraftId)
        : modoExternos
          ? []
          : [
              ...new Set(
                vEscalas
                  .map((e) => e.aeronave_id)
                  .filter(
                    (id): id is string => id != null && id !== aircraftId,
                  ),
              ),
            ];
      const otrasMatriculas = otrosAvionIdsFila.map(
        (id) => matriculaPorAvion.get(id) ?? '¿?',
      );
      const pctTexto = `${(Math.round(factor * 1000) / 10).toLocaleString(
        'es-MX',
      )} %`;
      // Peso del reparto (fuente única): `participacionPorAeronave` solo
      // emite 'tramos' (partes iguales por tramo vendido) o 'unico' — nunca
      // horas (ni cotizadas ni tacos: regla literal del cliente, #105
      // "mitad y mitad").
      const pesoTexto =
        part?.fuente === 'tramos'
          ? 'reparto por tramo (partes iguales por tramo vendido)'
          : null;
      // Vuelo EXTERNO (operador ajeno, con o sin avión de referencia): la
      // ruta lo dice — "… · EXTERNO XA-TYV".
      const rutaBase = `${codigos.join('-')}${
        esExterno ? ` · EXTERNO ${operadorExterno ?? '¿?'}` : ''
      }`;
      // Tramos CANCELADOS de este avión (etiqueta de la fila "solo gastos").
      const tramosCanceladosTexto = vEscalasTodas
        .filter(
          (e) =>
            e.cancelada_at != null &&
            (e.aeronave_id ?? v.aeronave_id) === aircraftId,
        )
        .map((e) => `${e.origen_iata ?? '?'}→${e.destino_iata ?? '?'}`)
        .join(', ');
      const ruta = esCompartido
        ? soloGastosCancelado
          ? `${rutaBase} · TRAMO CANCELADO (solo gastos${
              tramosCanceladosTexto ? `: ${tramosCanceladosTexto}` : ''
            }; venta en ${
              matriculaPorAvion.get(v.aeronave_id ?? '') ?? 'el avión principal'
            })`
          : conParte
            ? `${rutaBase} · COMPARTIDO ${pctTexto} (con ${
                matriculaPorAvion.get(v.aeronave_id ?? '') ??
                'el avión principal'
              }${pesoTexto ? ` · ${pesoTexto}` : ''})`
            : `${rutaBase} · COMPARTIDO (sin venta aquí: sus tramos no participan; venta en ${
                matriculaPorAvion.get(v.aeronave_id ?? '') ??
                'el avión principal'
              })`
        : part != null && !conParte && otrasMatriculas.length
          ? // Principal SIN participación (su único tramo vendido se canceló
            // y el resto lo voló otro avión): la venta — y la parte de
            // VuelaTour — la reporta el otro libro (`avionQueReporta`).
            `${rutaBase} · SIN VENTA AQUÍ (sus tramos no participan; venta en ${otrasMatriculas.join(
              ', ',
            )})`
          : multiAvion
            ? `${rutaBase} · ${pctTexto} (tramos también en ${otrasMatriculas.join(
                ', ',
              )}${pesoTexto ? ` · ${pesoTexto}` : ''})`
            : otrasMatriculas.length
              ? `${rutaBase} · tramos también en ${otrasMatriculas.join(', ')}`
              : rutaBase;
      const folio = v.folio != null ? String(v.folio) : v.id.slice(0, 8);
      const etiqueta = `Vuelo #${folio} (${
        v.fecha_vuelo ? diaVuelo(v.fecha_vuelo) : 'sin fecha'
      } ${ruta})`;

      // ----- Bloque VENTA -----
      // REGLA DEL CLIENTE (28-ago-2026, sustituye a la del 7-ago): el TOTAL
      // de la fila es la VENTA DEL AVIÓN = tiempo de vuelo + ajuste + el IVA
      // proporcional de esas partes (particionIngresoVuelo, fuente única —
      // jamás recalcular a mano). TUAS, extras, pernocta y la COMISIÓN DEL
      // VENDEDOR (regla A, 28-ago tarde: "como un extra") con su IVA son
      // INGRESO DE VUELATOUR: salen de la fila (otros_ingresos_usd) y viven
      // en la pestaña "Otros movimientos" del general, donde el pago al
      // vendedor se aparea como egreso. La venta por horas (D×H) queda como
      // columna informativa.
      // MULTI-AVIÓN (regla B): la venta del avión, su IVA, las horas
      // cobradas y los cobros se reparten por tramo con `parteAvion`
      // (repartirUsd: Σ partes entre libros == monto del vuelo exacto); la
      // fila compartida lleva SU parte y la del principal la suya. Una fila
      // sin participación (factor 0) va con el bloque venta vacío.
      // CANCELADO: no se cobran horas (la venta es lo retenido, abajo).
      // Horas cobradas de TODO el viaje (candado "recotizar" del principal).
      const horasCobrablesVuelo = cancelado
        ? 0
        : (num(v.tiempo_cobrable_hr) ?? 0);
      // D = parte de este avión de las horas cobradas (mismo reparto por
      // residuo mayor que el dinero: Σ D entre libros == horas del vuelo).
      const D = conParte ? parteAvion(horasCobrablesVuelo) : 0; // horas cobradas
      const E = conParte ? num(v.tarifa_hora_usd) : null;
      // Total del VUELO que paga el cliente (sin repartir: pendientes y red
      // de seguridad de "pagado completo" comparan contra el vuelo entero).
      const totalSistemaUsd = conParte ? num(v.monto_total_usd) : null;
      const ivaSistemaUsd = conParte ? num(v.iva_usd) : null;
      // Partición del ingreso (null sin participación: sin venta aquí).
      // pPrecio = la partición SOLO cuando hay precio (> 0); sin precio la
      // fila cae al respaldo horas × tarifa como siempre.
      const p: ParticionIngreso | null = conParte
        ? particionIngresoVuelo(v)
        : null;
      // CANCELADO: la partición NO aplica a la venta (p queda solo para el
      // total informativo de la cotización); I/J salen de los cobros.
      const pPrecio = p != null && p.total_usd > 0 && !cancelado ? p : null;
      // Con/sin IVA por vuelo (columna G del libro): si la cotización lleva
      // IVA, G = E × iva_pct REAL de la cotización (snapshot/columna; 0.16
      // si no hay dato); si no (sin factura / efectivo), 0.
      const conIva = (ivaSistemaUsd ?? 0) > 0;
      const G = E != null ? (conIva ? round2(E * ivaPctDe(v)) : 0) : null;
      const H = E != null ? round2(E + (G ?? 0)) : null;
      // Venta por horas (informativa) — el libro original la usaba como la
      // fila entera.
      const ventaHorasUsd = H != null && D > 0 ? round2(D * H) : null;
      // VENTA DEL AVIÓN (I) y su IVA proporcional (J). Sin cotización,
      // respaldo = horas × tarifa. Si el desglose no cuadra con el total
      // (pPrecio.inconsistente) la partición devuelve el total COMPLETO al
      // avión (no inventa dinero) y se avisa en pendientes.
      const kCapturado = pos(v.tc_usd_mxn);
      const kDetalle = kCapturado == null ? tcOficialPorVuelo.get(v.id) : null;
      const K = kCapturado ?? kDetalle?.tc ?? null;
      const kOficial = kCapturado == null && K != null;
      // CANCELADO (regla 28-ago tarde): VENTA = lo realmente cobrado —
      // cobrosEnUsd (fuente única; 100 % del avión, sin partición: los
      // TUAS/extras nunca se pagaron). Un cobro MXN sin TC toma K de
      // respaldo; si tampoco hay, se EXPONE en pendientes (jamás se suma
      // crudo). Si la cotización llevaba IVA, el cobro lo incluye: J se
      // desglosa hacia atrás con el iva_pct real. Sin cobros → venta $0
      // (los costos siguen restando: es la pérdida real del cancelado).
      // MULTI-AVIÓN: lo retenido también se reparte (parteAvion).
      const cobrosCancelado =
        cancelado && conParte ? cobrosEnUsd(vCobros, K, kCapturado) : null;
      let I: number | null;
      let J: number | null;
      if (cobrosCancelado != null) {
        I = parteAvion(cobrosCancelado.total_usd);
        const conIvaCancelado = conIva || pos(v.iva_pct) != null;
        J = conIvaCancelado ? round2(I - I / (1 + ivaPctDe(v))) : 0;
      } else {
        // Parte de ESTE avión de la venta del avión y de su IVA (regla B);
        // en vuelos de un solo avión parteAvion devuelve el monto tal cual.
        I = pPrecio != null ? parteAvion(pPrecio.avion_usd) : ventaHorasUsd;
        J =
          pPrecio != null
            ? parteAvion(pPrecio.iva_avion_usd)
            : ivaSistemaUsd != null
              ? parteAvion(ivaSistemaUsd)
              : G != null && D > 0
                ? round2(D * G)
                : null;
      }
      const L = I != null && K != null ? round2(I * K) : null;
      const M = J != null && K != null ? round2(J * K) : null;
      const N = L != null ? round2(L - (M ?? 0)) : null;
      // Ingreso de VUELATOUR de la fila (TUAS + extras + pernocta + comisión
      // del vendedor + su IVA + centavos de redondeo), EXCLUIDO de I: cierra
      // al centavo contra el total del cliente (I + otrosIngresosUsd ==
      // monto_total_usd en vuelos de un solo avión; en multi-avión, Σ I de
      // los libros + otrosIngresosUsd del principal == monto_total_usd).
      // No es de ningún avión: SOLO en la fila del avión que REPORTA
      // (`avionQueReporta`: el principal si participa; si no, el primer
      // participante) — 0 en las demás filas, que sí llevan su parte de la
      // venta.
      // CANCELADO: 0 — su dinero real ya es venta del avión; nada de la
      // cotización va a "Otros movimientos" (allá solo quedan sus egresos).
      const otrosIngresosUsd =
        p == null ? null : cancelado || !reporta ? 0 : p.vuelatour_usd;
      if (otrosIngresosUsd != null) otrosIngresosPeriodoUsd += otrosIngresosUsd;
      // Total de la cotización (lo que paga el cliente) y factor de venta —
      // informativos al lado de la venta del avión para que el cruce se vea.
      // MULTI-AVIÓN con precio: total de la FILA = su parte de la venta +
      // la parte de VuelaTour si esta fila la reporta (Σ filas de los libros
      // == total del cliente; así el consolidado no duplica la cotización).
      // Total del VUELO (sin repartir) para la red de seguridad de "pagado
      // completo". CANCELADO: la cotización viaja solo como referencia (sin
      // repartir). Si el principal no participa (factor 0) su fila no lleva
      // partición (p null) y el total del cliente lo publica completo el
      // avión que reporta (venta 100 % + VuelaTour).
      const totalCotizacionVueloUsd =
        totalSistemaUsd != null ? round2(totalSistemaUsd) : null;
      // Total del CLIENTE en pesos por la FUENTE ÚNICA (17-sep-2026): el
      // `monto_total_mxn` que compuso el motor (incluye los renglones
      // nativos en MXN) y, solo si el vuelo no lo tiene, el respaldo
      // histórico total × K. Recalcularlo siempre era lo que separaba este
      // libro de la cotización que vio el cliente.
      const totalCotizacionVueloMxn =
        totalCotizacionVueloUsd == null
          ? null
          : (totalMxnDeVuelo(v) ??
            (K != null ? round2(totalCotizacionVueloUsd * K) : null));
      const totalCotizacionUsd =
        multiAvion && !cancelado && p != null
          ? round2((I ?? 0) + (otrosIngresosUsd ?? 0))
          : totalCotizacionVueloUsd;
      // Multi-avión: la PARTICIÓN de esta fila sí se convierte con K (es una
      // porción, no el total del cliente). Cuando la fila ES el vuelo entero,
      // hereda el total exacto de arriba para no volver a inventar centavos.
      const totalCotizacionMxn =
        totalCotizacionUsd == null
          ? null
          : totalCotizacionUsd === totalCotizacionVueloUsd
            ? totalCotizacionVueloMxn
            : K != null
              ? round2(totalCotizacionUsd * K)
              : null;
      // CANCELADO: 100 % del avión (sin partición).
      const ventaFactor = p != null ? (cancelado ? 1 : p.factor_avion) : null;

      // ----- COMISIONES A CARGO DEL AVIÓN (6-oct-2026, API 0.0.65) -----
      // Vigencia por día Cancún del vuelo ≥ `comisiones_al_avion_desde`.
      // `reglaComisiones` decide lo que ENTRÓ (cada COBRO n y COBRADO REAL en
      // NETO: bruto − comisión bancaria) en TODA fila, EXTERNOS incluido;
      // `comisiones` (columna COMISIONES y ganancia después de ellas) solo en
      // la fila de un AVIÓN con parte de la venta — el libro EXTERNOS no
      // tiene avión ni socios que absorban nada: su comisión bancaria sigue
      // completa en «otros movimientos» de VuelaTour. Aritmética en la fuente
      // única `comisionesDelVuelo` (la MISMA del reparto a socios): banco =
      // comisión × el factor con que el cobro se prorratea al avión
      // (`ventaFactor`, topado con sobrecobro) y la parte de ESTE avión con
      // `parteAvion`, SOLO en la vigencia; vendedor = los pagos «Comisión del
      // vendedor (avión)» (13-oct-2026, API 0.0.74, invariante 61: Σ de los
      // gastos `COMISION_VENDEDOR_AVION` del vuelo, convertidos con tc_gasto
      // ?? K) × `parteAvion`, con el vuelo COMPLETADO o CANCELADO con cobros
      // retenidos, en CUALQUIER fecha (la «(VuelaTour)» nunca: la paga
      // VuelaTour en «otros movimientos»). Sin pago capturado no resta nada
      // (la provisión murió). La regla de estados vive en la fuente única:
      // aquí viaja `estado`. `gastos` = la lista COMPLETA del vuelo
      // (`gastosPorVuelo`), NO `vGastos`: esa filtra por el avión del gasto y
      // una comisión sellada a otro avión (caso i5) se perdería — el avión
      // del gasto es solo referencia (invariante 31); el util elige el lado
      // en JS. `calcComisiones` se calcula para TODA fila de avión con parte
      // (sus contadores alimentan los pendientes); la fila lleva COMISIONES
      // solo con `lleva_comisiones` (vigencia, o un pago «(avión)» absorbido
      // antes de ella): sin eso, null y la fila es la de siempre.
      // `reglaComisiones` (la vigencia) sigue decidiendo SOLO lo que ENTRÓ
      // (R1: neto de cada cobro), sin cambio.
      const reglaComisiones = aplicaComisionesAlAvion(
        diaCancun(v.fecha_vuelo),
        vigencia,
      );
      const calcComisiones: ComisionesDelVuelo | null =
        !modoExternos && conParte
          ? comisionesDelVuelo({
              diaVuelo: diaCancun(v.fecha_vuelo),
              vigenteDesde: vigencia,
              cobros: vCobros,
              gastos: gastosPorVuelo.get(v.id) ?? [],
              tcVenta: K,
              particion: p,
              estado: v.estado,
              parteAvion,
              participacion: factor,
              vendedorNombre: nombreVendedorDeVuelo(v),
            })
          : null;
      const comisiones: ComisionesDelVuelo | null =
        calcComisiones?.lleva_comisiones === true ? calcComisiones : null;

      // ----- Bloque TIEMPO/TACO (derivado de tacómetros, fuente única) -----
      // Solo tramos volados en ESTE avión: con asignación por tramo, un tramo
      // en otro avión tiene tacómetro propio y mezclaría lecturas.
      // Herencia del avión del tramo (escala.aeronave_id ?? vuelo.aeronave_id):
      // en la fila del principal, los tramos sin avión propio son suyos; en la
      // fila COMPARTIDA solo cuentan los tramos explícitamente de este avión.
      // Observaciones del equipo sobre las lecturas de los tramos de ESTE
      // avión: van a las celdas TACO INICIO (salidas) y TACO FINAL
      // (llegadas) del Excel — ámbar + nota con quién y cuándo.
      const obsLinea = (e: EscalaRow, lado: 'salida' | 'llegada'): string => {
        const texto =
          lado === 'salida' ? e.taco_salida_obs : e.taco_llegada_obs;
        const autor = e.taco_obs_updated_by
          ? (obsAutores.get(e.taco_obs_updated_by) ?? 'equipo')
          : 'equipo';
        const fechaObs = diaCancun(e.taco_obs_updated_at);
        return `${e.origen_iata ?? '?'}→${e.destino_iata ?? '?'} ${lado}: ${
          texto ?? ''
        } — ${autor}${fechaObs ? `, ${fechaObs}` : ''}`;
      };
      // EXTERNOS: el horómetro del avión ajeno no es de la flota — tacos y
      // horas vacíos (la fila no se regaña por ello: esExterno).
      const escalasDelAvion = modoExternos
        ? []
        : vEscalas.filter(
            (e) => (e.aeronave_id ?? v.aeronave_id) === aircraftId,
          );
      let horas: number | null = null;
      for (const e of escalasDelAvion) {
        const s = num(e.taco_salida);
        const l = num(e.taco_llegada);
        if (s == null || l == null) continue;
        const h = l - s;
        if (h <= 0) continue;
        horas = (horas ?? 0) + h;
      }
      const O = r2(horas);
      const salidas = escalasDelAvion
        .map((e) => num(e.taco_salida))
        .filter((x): x is number => x != null);
      const llegadas = escalasDelAvion
        .map((e) => num(e.taco_llegada))
        .filter((x): x is number => x != null);
      const P = salidas.length ? salidas[0] : null;
      const Q = llegadas.length ? llegadas[llegadas.length - 1] : null;
      // Salto INTERNO: la salida de un tramo no empalma con la llegada del
      // tramo anterior DEL MISMO vuelo (el error de captura más común — un
      // dígito mal tecleado infla las horas facturadas y P/Q siguen
      // empalmando con los vuelos vecinos, así que la cadena no lo ve).
      let saltoInterno: string | null = null;
      for (let i = 1; i < escalasDelAvion.length; i++) {
        const sal = num(escalasDelAvion[i].taco_salida);
        const lleg = num(escalasDelAvion[i - 1].taco_llegada);
        if (sal == null || lleg == null) continue;
        if (Math.abs(sal - lleg) > 0.004) {
          const e = escalasDelAvion[i];
          saltoInterno = `${(e.origen_iata as string) ?? '?'}→${(e.destino_iata as string) ?? '?'}: salida ${sal} vs llegada previa ${lleg}`;
          break;
        }
      }

      // ----- Bloque COSTOS (MXN) -----
      // Conversión de un gasto USD a MXN: tc_gasto ?? Z del vuelo ?? TC
      // promedio del periodo. Sin ningún TC → null (pendiente), JAMÁS crudo.
      const gastoMxn = (g: GastoRow): number | null => {
        const monto = num(g.monto) ?? 0;
        if (g.moneda === 'MXN') return monto;
        const tc = pos(g.tc_gasto) ?? z ?? tcPromedio;
        return tc != null ? monto * tc : null;
      };
      // ----- USD INFORMATIVO POR GASTO (19-oct-2026, API 0.0.98, invariante
      // 96) ----- La columna USD de la fila ya no es «Y ÷ z» (los pesos del
      // vuelo entre un solo T.C.): cada gasto se pasa a dólares como lo hace
      // el reparto a socios —USD tal cual; MXN con su `tc_gasto` propio, si no
      // el T.C. OFICIAL de SU día (`tcUsdDeGastoMxn`), y como respaldo el T.C.
      // de costos del vuelo o el promedio de las hojas—. Los PESOS (`opMxn`,
      // `Y`, la cascada MXN) NO cambian: son la cifra real desde el 0.0.94.
      // Una parte (operación o FBO de una factura con desglose IA) se lleva su
      // proporción del USD del gasto. Si algún gasto no llega a dólares, la
      // columna USD de la fila queda vacía (`costoUsdOk`), igual que antes
      // cuando faltaba z.
      const gastoUsd = (g: GastoRow): number | null => {
        const monto = num(g.monto) ?? 0;
        if (g.moneda !== 'MXN') return monto;
        const conv = tcUsdDeGastoMxn(
          g,
          z ?? tcPromedio,
          z != null
            ? `T.C. de costos del vuelo #${v.folio}`
            : 'T.C. promedio de las hojas',
        );
        return conv != null ? monto / conv.tc : null;
      };
      let costoUsd = 0;
      let costoUsdOk = true;
      const sumarUsd = (g: GastoRow, parteMxn: number, totalMxn: number) => {
        const u = gastoUsd(g);
        if (u == null) {
          costoUsdOk = false;
          return;
        }
        costoUsd += totalMxn !== 0 ? (u * parteMxn) / totalMxn : u;
      };
      let opMxn: number | null = null;
      let pilotoMxn: number | null = null;
      let otrosMxn: number | null = null;
      // Operación por aeropuerto (clave = IATA o '' = sin aeropuerto).
      const opPorAeropuerto = new Map<string, number>();
      const iatasRuta = [
        ...new Set(
          vEscalas
            .flatMap((e) => [e.origen_iata, e.destino_iata])
            .filter((x): x is string => !!x)
            .map((x) => x.toUpperCase()),
        ),
      ];
      const aeropuertoDeGasto = (g: GastoRow): string => {
        const candidatos = iatasRuta.length
          ? iatasRuta
          : [...aeropuertoPorIata.keys()];
        const buscar = (texto: string): string | null => {
          const t = normalizar(texto);
          if (!t) return null;
          for (const iata of candidatos) {
            if (new RegExp(`(^|[^a-z])${iata.toLowerCase()}([^a-z]|$)`).test(t))
              return iata;
          }
          for (const iata of candidatos) {
            const cat = aeropuertoPorIata.get(iata);
            if (cat?.tokens.some((tok) => t.includes(tok))) return iata;
          }
          return null;
        };
        const porLugar = g.lugar ? buscar(String(g.lugar)) : null;
        if (porLugar) return porLugar;
        const esc = g.escala_id ? escalaPorId.get(g.escala_id) : undefined;
        if (esc?.destino_iata) return esc.destino_iata.toUpperCase();
        const prov = Array.isArray(g.proveedor)
          ? g.proveedor[0]?.nombre
          : g.proveedor?.nombre;
        return buscar(`${(g.notas ?? '').split('\n')[0]} ${prov ?? ''}`) ?? '';
      };
      const sumarOp = (g: GastoRow, monto: number) => {
        opMxn = (opMxn ?? 0) + monto;
        const k = aeropuertoDeGasto(g);
        opPorAeropuerto.set(k, (opPorAeropuerto.get(k) ?? 0) + monto);
      };
      // TUA pagado de la fila (categoría TUAS + parte embebida): SOLO
      // informativo (regla 7, 28-ago) — no entra a Y ni a ninguna hoja.
      let tuaPagadoMxn: number | null = null;
      // Extensión de horario pagada (1-oct-2026, misma regla que el TUA):
      // SOLO informativo, no suma a OPERACIONES ni a OTROS.
      let extensionPagadaMxn: number | null = null;
      let usdSinTc = 0;
      let usdSinTcMonto = 0;
      // Desglose por celda (nota de Excel): una línea por gasto, con la
      // categoría, el proveedor/nota y el monto — "Comida · Starbucks — $206.00".
      const opDetalle: string[] = [];
      const pilotoDetalle: string[] = [];
      const otrosDetalle: string[] = [];
      // Costo del operador externo ESTIMADO (5-nov-2026, invariante 117):
      // true cuando OPERACIONES carga el costo COTIZADO porque aún no hay
      // gasto que lo cubra (ni marcado como pago al operador ni
      // coincidente). pyservices pinta la celda en ámbar; la nota dice
      // «ESTIMADO».
      let costoOperadorEstimado = false;
      // VÍNCULOS gasto → celda (13-oct-2026, API 0.0.75, invariante 72):
      // TODA rama de abajo que empuja una línea de *Detalle nacida de un
      // GASTO empuja su vínculo con el MISMO monto. TUA y traslados van
      // como 'nota' (no suman); un USD sin T.C. como 'sin_tc'. El costo del
      // operador externo y el encabezado «Op CUN» NO llevan vínculo (no son
      // gastos). Metadatos: jamás se suman.
      const opVinculos: BalanceVinculoGastoPayload[] = [];
      const pilotoVinculos: BalanceVinculoGastoPayload[] = [];
      const otrosVinculos: BalanceVinculoGastoPayload[] = [];
      const vincular = (
        lista: BalanceVinculoGastoPayload[],
        g: GastoRow,
        rol: BalanceVinculoGastoPayload['rol'],
        montoMxn: number | null,
        gastoMxn?: number | null,
      ): void => {
        if (!g.id) return;
        const v: BalanceVinculoGastoPayload = {
          id: g.id,
          rol,
          monto_mxn: montoMxn == null ? null : round2(montoMxn),
        };
        if (
          gastoMxn != null &&
          (montoMxn == null || Math.abs(gastoMxn - montoMxn) >= 0.005)
        ) {
          v.gasto_mxn = round2(gastoMxn);
        }
        lista.push(v);
      };
      const fmtMonto = (n: number) =>
        round2(n).toLocaleString('es-MX', {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        });
      const lineaDetalle = (
        g: GastoRow,
        mxn: number,
        sufijo = '',
        montoTexto?: string,
      ): string => {
        const prov = Array.isArray(g.proveedor)
          ? g.proveedor[0]?.nombre
          : g.proveedor?.nombre;
        // Solo la primera línea de la nota, recortada: la nota de celda es un
        // vistazo, no el expediente (ese vive en Gastos).
        // Una salida de bodega sin precio de compra ni de venta (19-oct-2026):
        // el socio lee qué se cargó, no el margen de la tienda.
        const nota = detalleSinPreciosDeBodega((g.notas ?? '').split('\n')[0])
          .trim()
          .slice(0, 60);
        // EXTERNOS: si el gasto del vuelo ajeno quedó sellado a un avión de
        // flota, la nota lo dice (no vive en el libro de ese avión).
        const avionSellado =
          modoExternos && g.aeronave_id
            ? (matriculaPorAvion.get(g.aeronave_id) ?? null)
            : null;
        const etiqueta = [
          `${etiquetaCategoriaGasto(g.categoria)}${sufijo}`,
          prov || null,
          nota || null,
          avionSellado ? `sellado a ${avionSellado}` : null,
        ]
          .filter(Boolean)
          .join(' · ');
        return `${etiqueta} — ${montoTexto ?? `$${fmtMonto(mxn)}`}`;
      };
      for (const g of vGastos) {
        // PERMISO va a su hoja (con o sin vuelo) y se excluye del costo del
        // vuelo para no contar doble; INDIRECTO no es costo directo.
        // GAS (26-ago-2026): el combustible dejó de ser costo POR VUELO — se
        // controla por avión/mes en su propia hoja "combustible" y resta UNA
        // sola vez en la cascada del balance (como indirectos/otros/permisos).
        if (
          g.categoria === 'PERMISO' ||
          g.categoria === 'INDIRECTO' ||
          g.categoria === 'GAS'
        )
          continue;
        // LA CATEGORÍA MANDA (regla del cliente, 11-sep-2026): OTRO, NOMINA,
        // GASOLINA, FIJO y VISITA son gasto de la EMPRESA aunque el gasto
        // traiga vuelo — no restan en NINGUNA columna de la fila ni en la
        // cascada del avión. Su lugar es la hoja "otros gastos" del Balance
        // general VuelaTour (`gastosEmpresaYSueltos`), donde el vuelo queda
        // como referencia ("· vuelo #123"). Antes la categoría OTRO con
        // vuelo caía en la columna OTROS (regla del 27-jul).
        // Las DOS categorías del pago al vendedor (28-sep-2026, invariante
        // 31; 13-oct-2026, invariante 61) tampoco son costo de las columnas
        // genéricas: la «(VuelaTour)» vive en «otros movimientos» del general
        // apareada con la comisión cobrada y la «(avión)» resta SOLO en la
        // columna COMISIONES (`comisionesDelVuelo`). Sin esto caerían a
        // OPERACIONES como «categoría futura no mapeada» (y la «(avión)» se
        // restaría dos veces).
        if (CAT_FUERA_DEL_AVION.has(g.categoria)) continue;
        if (g.categoria === 'TUAS') {
          // REGLA DEL CLIENTE (28-ago-2026, sustituye a la del 26-ago): el
          // TUA pagado es SOLO NOTA en la celda de OPERACIÓN — no suma en OP
          // ni resta en ninguna hoja. Coherente con la venta: el TUA cobrado
          // al cliente tampoco está en la venta de la fila (es ingreso de
          // VuelaTour) y el par cobrado↔pagado vive en "Otros movimientos"
          // del general. Se acumula un informativo por fila (tua_pagado_mxn)
          // que NO entra a ningún total de dinero. Misma cadena de TC que la
          // nota (tc_gasto ?? z ?? tcPromedio).
          const mxnTua = gastoMxn(g);
          const sufijoTua = sufijoEfectivo(g.medio_pago);
          opDetalle.push(
            lineaDetalle(
              g,
              mxnTua ?? 0,
              sufijoTua,
              // Mismo vocabulario que el desglose de las notas del gasto;
              // la regla "solo nota" vive en el pie ** de la hoja (leyendas
              // distintas parecían texto inventado — 24-ago).
              mxnTua != null
                ? `TUA $${fmtMonto(mxnTua)}**`
                : `TUA $${fmtMonto(num(g.monto) ?? 0)} ${g.moneda ?? 'USD'} sin TC**`,
            ),
          );
          vincular(opVinculos, g, 'nota', null, mxnTua);
          if (mxnTua != null) {
            tuaPagadoMxn = (tuaPagadoMxn ?? 0) + mxnTua;
          } else {
            pendientes.push(
              `${etiqueta}: TUA en ${g.moneda ?? 'USD'} por $${(
                num(g.monto) ?? 0
              ).toLocaleString('en-US')} sin ningún TC — la nota queda sin MXN`,
            );
          }
          continue;
        }
        const mxn = gastoMxn(g);
        if (mxn == null) {
          usdSinTc += 1;
          usdSinTcMonto += num(g.monto) ?? 0;
          // Aún no suma: el vínculo dice en qué columna caerá con su T.C.
          vincular(
            CAT_PILOTO.has(g.categoria)
              ? pilotoVinculos
              : CAT_OTROS.has(g.categoria)
                ? otrosVinculos
                : opVinculos,
            g,
            'sin_tc',
            null,
          );
          continue;
        }
        // "(efectivo)" en la nota es informativo: NO cambia la columna.
        const sufijo = sufijoEfectivo(g.medio_pago);
        // Partes TUA/FBO EMBEBIDAS en la factura (leídas por IA — caso ASUR
        // "aterrizaje, pernocta, TUA, plataforma, servicio FBO"): el desglose
        // MANDA sobre la categoría que eligió el capturista. Regla del libro
        // manual (TUA 17-ago-2026, FBO 18-ago-2026): a OPERACIONES va SOLO la
        // operación, el FBO se separa a la columna OTROS (SÍ es costo — ej.
        // factura $154.14 = Op $67.14 + FBO $87.00) y el TUA no suma a ningún
        // costo (traslado al pasajero); la nota lleva las partes POR SEPARADO.
        // EXTENSIÓN DE HORARIO (1-oct-2026, caso #192): mismo trato que el
        // TUA — traslado al cliente, solo nota «Extensión de horario (IVA
        // incluido) $X**»; sin IA, el respaldo por TEXTO de las notas
        // (`partesDeGasto`, caso #314).
        // Exclusiones: CATS_SIN_TUA_EMBEBIDO + las categorías de EMPRESA
        // (11-sep-2026), que ni siquiera llegan aquí (el loop las saltó
        // arriba) y que "Otros movimientos" del general también salta — el
        // TUA pagado de un vuelo debe ser el MISMO número en ambas hojas y
        // un OTRO/FIJO con vuelo viaja ENTERO a la hoja "otros gastos".
        const separarPartes = (): {
          opParte: number;
          tuaParte: number;
          fboParte: number;
          extParte: number;
        } | null => {
          // Un parcial del reparto manual jamás se separa: sus renglones IA
          // son de la factura completa y no cuadran con el parcial.
          if (g.es_reparto_parcial || CATS_SIN_TUA_EMBEBIDO.has(g.categoria))
            return null;
          const montoNativo = num(g.monto) ?? 0;
          if (montoNativo <= 0) return null;
          // Fuente única: conceptos IA (base = monto − propina) o, sin
          // ellos, el respaldo por texto de la extensión.
          const partes = partesDeGasto(g);
          if (
            !partes ||
            (partes.tua <= 0 && partes.fbo <= 0 && partes.extension <= 0)
          )
            return null;
          // Conversión proporcional a MXN con el MISMO factor del gasto; la
          // operación cierra por diferencia para que las partes SUMEN el
          // gasto exacto (fiabilidad numérica del libro).
          const tuaParte = round2((partes.tua * mxn) / montoNativo);
          const fboParte = round2((partes.fbo * mxn) / montoNativo);
          let extParte = round2((partes.extension * mxn) / montoNativo);
          let opParte = round2(mxn - tuaParte - fboParte - extParte);
          // Gasto USD con varias partes y Operación 0 (TUA + extensión, p.
          // ej.): el redondeo por parte puede dejar −1/−2 ¢. SOLO con
          // extensión (misma regla que `desgloseGastoPartes`) los absorbe la
          // extensión — sin esto la factura entera caía a OPERACIONES y la
          // extensión se contaba además en «Otros movimientos». Sin
          // extensión, la regla de siempre (null).
          if (opParte < 0 && opParte >= -0.02 && extParte > 0) {
            extParte = round2(extParte + opParte);
            opParte = 0;
          }
          if (opParte < 0) return null; // no cuadra: mejor no separar
          return { opParte, tuaParte, fboParte, extParte };
        };
        if (CAT_PILOTO.has(g.categoria)) {
          pilotoMxn = (pilotoMxn ?? 0) + mxn;
          sumarUsd(g, mxn, mxn);
          pilotoDetalle.push(lineaDetalle(g, mxn, sufijo));
          vincular(pilotoVinculos, g, 'suma', mxn);
        } else {
          // OPERACIONES, ATERRIZAJE, REFACCION, SERVICIOS, FBO, COMISARIATO
          // y cualquier categoría futura no mapeada (FIJO/OTRO ya no llegan:
          // CAT_FUERA_DEL_AVION arriba). Con desglose IA reconocible la
          // factura se REPARTE entre columnas (op → OPERACIONES, FBO →
          // OTROS, TUA y extensión de horario → solo nota); sin desglose, la
          // categoría decide la columna completa como siempre.
          const sep = separarPartes();
          // TUA de la OFICINA (13-oct-2026, invariante 66): la nota dice
          // cuándo la TUA la fijó la oficina y cuándo anuló («0») una que la
          // IA sí separaba. Sin `tua_incluida`, el texto es byte-idéntico.
          const marcaTua =
            tuaIncluidaDe(g) !== null ? SUFIJO_TUA_FIJADA_OFICINA : '';
          const tuaAnulada = tuaAnuladaPorOficina(g);
          if (sep) {
            // Espejo EXACTO del desglose impreso en las notas del gasto
            // (Operación / TUA (IVA incluido) / Extensión de horario (IVA
            // incluido)): leyendas distintas hacían dudar de la fuente. La
            // regla de los traslados vive en el pie **.
            const trozoExt =
              sep.extParte > 0
                ? `Extensión de horario (IVA incluido) $${fmtMonto(sep.extParte)}**`
                : null;
            const trozos = [
              sep.opParte > 0 ? `Operación $${fmtMonto(sep.opParte)}` : null,
              sep.fboParte > 0
                ? `FBO $${fmtMonto(sep.fboParte)} (en OTROS)`
                : null,
              sep.tuaParte > 0
                ? `TUA (IVA incluido) $${fmtMonto(sep.tuaParte)}**${marcaTua}`
                : null,
              trozoExt,
              tuaAnulada ? NOTA_TUA_CERO_OFICINA : null,
            ]
              .filter(Boolean)
              .join(' · ');
            // Regla 28-ago-2026: la parte TUA embebida es SOLO NOTA (no
            // resta en ninguna hoja); las partes de operación/FBO se quedan
            // en las columnas del vuelo. Informativo por fila. La extensión
            // de horario (1-oct-2026) igual: ni OPERACIONES ni OTROS.
            if (sep.tuaParte > 0) {
              tuaPagadoMxn = (tuaPagadoMxn ?? 0) + sep.tuaParte;
            }
            if (sep.extParte > 0) {
              extensionPagadaMxn = (extensionPagadaMxn ?? 0) + sep.extParte;
            }
            if (sep.opParte > 0) {
              sumarOp(g, sep.opParte);
              sumarUsd(g, sep.opParte, mxn);
              opDetalle.push(lineaDetalle(g, mxn, sufijo, trozos));
              vincular(opVinculos, g, 'suma', sep.opParte, mxn);
            }
            if (sep.fboParte > 0) {
              otrosMxn = (otrosMxn ?? 0) + sep.fboParte;
              sumarUsd(g, sep.fboParte, mxn);
              vincular(otrosVinculos, g, 'suma', sep.fboParte, mxn);
              otrosDetalle.push(
                lineaDetalle(
                  g,
                  sep.fboParte,
                  sufijo,
                  [
                    sep.opParte > 0
                      ? `FBO $${fmtMonto(sep.fboParte)} (la operación va en OPERACIONES)`
                      : `FBO $${fmtMonto(sep.fboParte)}`,
                    sep.opParte <= 0 && sep.tuaParte > 0
                      ? `TUA (IVA incluido) $${fmtMonto(sep.tuaParte)}**${marcaTua}`
                      : null,
                    sep.opParte <= 0 ? trozoExt : null,
                  ]
                    .filter(Boolean)
                    .join(' · '),
                ),
              );
            }
            // Factura que quedó SOLO en traslados (TUA y/o extensión de
            // horario; op y FBO en cero — caso #192): no toca columnas, pero
            // el dinero no desaparece del vistazo.
            if (sep.opParte <= 0 && sep.fboParte <= 0) {
              opDetalle.push(lineaDetalle(g, mxn, sufijo, trozos));
              vincular(opVinculos, g, 'nota', null, mxn);
            }
          } else if (CAT_OTROS.has(g.categoria)) {
            // OTROS = FBO sin desglose IA reconocible + COMISARIATO
            // (13-oct-2026, invariante 63): entero, con su línea en
            // `otros_detalle` («Comisariato · <proveedor/nota> — $X»).
            otrosMxn = (otrosMxn ?? 0) + mxn;
            sumarUsd(g, mxn, mxn);
            vincular(otrosVinculos, g, 'suma', mxn);
            otrosDetalle.push(
              tuaAnulada
                ? lineaDetalle(
                    g,
                    mxn,
                    sufijo,
                    `$${fmtMonto(mxn)} · ${NOTA_TUA_CERO_OFICINA}`,
                  )
                : lineaDetalle(g, mxn, sufijo),
            );
          } else {
            sumarOp(g, mxn);
            sumarUsd(g, mxn, mxn);
            vincular(opVinculos, g, 'suma', mxn);
            opDetalle.push(
              tuaAnulada
                ? lineaDetalle(
                    g,
                    mxn,
                    sufijo,
                    `$${fmtMonto(mxn)} · ${NOTA_TUA_CERO_OFICINA}`,
                  )
                : lineaDetalle(g, mxn, sufijo),
            );
          }
        }
      }
      // ----- Costo del OPERADOR externo (regla 28-ago, tarde) -----
      // Vuelo cubierto por un operador ajeno (con o sin avión de referencia):
      // lo pactado con él vive en vuelo.costo_externo_usd (misma fuente que
      // el reporte por vuelo y el reparto). Suma a la columna OPERACIONES en
      // MXN con el TC de VENTA (K) — sin K no se suma en falso: pendiente.
      // Solo en la fila del principal (ahí vive la venta); la fila
      // compartida no lo carga.
      // Regla de captura (16-oct-2026, invariante 88 — antes «el pago al
      // operador NO va como gasto»): la oficina SÍ captura el pago como
      // gasto (lo concilia con el banco y lo factura, caso #308). Si un
      // gasto de las columnas COINCIDE con el costo (±1 %, fuente única
      // `pagoOperadorExternoEnGastos`), ESE gasto es el pago: ya restó
      // arriba con lo REALMENTE pagado y el costo capturado queda como nota
      // «— cubierto por el gasto «…» (no se suma dos veces)». Sin
      // coincidencia, el costo suma como siempre y se avisa si hay gastos.
      // CANCELADO (verificación 28-ago, misma regla que el reparto): el costo
      // pactado con el operador NO se resta (el servicio no se prestó) ni se
      // reclama como "sin costo"; una penalización real del operador se
      // captura como gasto del vuelo y ya restó en las columnas de arriba.
      // Si hay costo capturado queda SOLO como nota informativa.
      if (esExterno && !esCompartido && cancelado) {
        const costoOperadorUsd = pos(v.costo_externo_usd);
        if (costoOperadorUsd != null) {
          opDetalle.push(
            `Costo operador externo (${operadorExterno ?? 'operador ¿?'}) $${costoOperadorUsd.toLocaleString(
              'en-US',
            )} USD — NO resta (vuelo cancelado; una penalización real del operador va como gasto del vuelo)`,
          );
        }
      } else if (esExterno && !esCompartido) {
        const costoOperadorUsd = pos(v.costo_externo_usd);
        const operadorTexto = operadorExterno ?? 'operador ¿?';
        // Gastos que SÍ restaron en las columnas de esta fila (el loop de
        // arriba ya los sumó; TUAS/GAS/PERMISO/INDIRECTO no restan aquí, ni
        // las categorías de EMPRESA —11-sep-2026— ni las dos del pago al
        // vendedor —28-sep y 13-oct-2026—) y cuál de ellos ES el pago al
        // operador: decisión ÚNICA en `pagoOperadorExternoEnGastos`.
        const pagoOp = pagoOperadorExternoEnGastos({
          esExterno,
          cancelado,
          costoUsd: costoOperadorUsd,
          tcVenta: K,
          gastos: vGastos,
        });
        const gastosColumna = pagoOp.candidatos;
        const gastosColumnaMxn = gastosColumna.reduce(
          (acc, g) => acc + (gastoMxn(g) ?? 0),
          0,
        );
        // Los pagos cubren SOLO si esta fila los contó (un USD sin ningún
        // T.C. quedó 'sin_tc', fuera de las columnas: ahí el costo sigue).
        // Invariante 110: con la MARCA de la oficina pueden ser varios
        // (anticipo + liquidación) y cubren aunque no coincidan con el costo
        // cotizado — y aunque no haya costo cotizado (el gasto ES el costo).
        const pagos = pagoOp.pagos.filter((g) => gastoMxn(g) != null);
        const cubre = pagos[0] ?? null;
        const textoPagos = pagos
          .map(
            (g) =>
              `«${etiquetaGastoPagoOperador(g)}» de $${fmtMonto(gastoMxn(g) ?? 0)}`,
          )
          .join(', ');
        const porQue = pagoOp.marcado
          ? pagos.length > 1
            ? `cubierto por ${pagos.length} gastos marcados como pago al operador: ${textoPagos}`
            : `cubierto por el gasto marcado como pago al operador ${textoPagos}`
          : `cubierto por el gasto ${textoPagos}`;
        if (costoOperadorUsd != null && cubre != null) {
          const costoTexto =
            pagoOp.costoMxn != null
              ? `$${fmtMonto(pagoOp.costoMxn)}`
              : `$${costoOperadorUsd.toLocaleString('en-US')} USD`;
          opDetalle.push(
            `Costo operador externo (${operadorTexto}) ${costoTexto} — ${porQue} (no se suma dos veces)`,
          );
          if (pagoOp.duplicados.length > 0) {
            pendientes.push(
              `${etiqueta}: el costo del operador externo (${operadorTexto}, $${costoOperadorUsd.toLocaleString(
                'en-US',
              )} USD) ya lo cubre el gasto «${etiquetaGastoPagoOperador(
                cubre,
              )}»${
                pagoOp.marcado ? ' (marcado como pago al operador)' : ''
              }, pero ${pagoOp.duplicados.length} gasto(s) más también coinciden (${pagoOp.duplicados
                .map(
                  (g) =>
                    `«${etiquetaGastoPagoOperador(g)}» $${fmtMonto(gastoMxn(g) ?? 0)}`,
                )
                .join(
                  ', ',
                )}) — posible pago duplicado: verifica y corrige en Gastos`,
            );
          }
        } else if (cubre != null) {
          // Invariante 110: marcado SIN costo cotizado — el gasto ES el costo
          // del vuelo: ni línea del costo ni aviso de «sin costo».
          opDetalle.push(
            `Pago al operador externo (${operadorTexto}): ${textoPagos} — marcado como pago al operador (la cotización no trae costo del operador; el gasto es el costo del vuelo)`,
          );
        } else if (costoOperadorUsd != null) {
          if (K != null) {
            const costoOperadorMxn = round2(costoOperadorUsd * K);
            opMxn = (opMxn ?? 0) + costoOperadorMxn;
            costoUsd += costoOperadorUsd;
            // Pedido de la oficina (5-nov-2026, invariante 117): mientras el
            // pago al operador no esté en Gastos, el costo es el COTIZADO —
            // la nota lo dice, la celda va en ámbar (bandera) y, sin ningún
            // gasto de columnas, el pendiente lo recuerda. Al capturar el
            // gasto marcado «Es el pago al operador externo» (invariante
            // 110) el balance toma lo pagado.
            costoOperadorEstimado = true;
            opDetalle.push(
              `Costo operador externo (${operadorTexto}) — $${fmtMonto(
                costoOperadorMxn,
              )} — ESTIMADO: es el precio cotizado al operador; el pago aún no está en Gastos (al registrarlo marcado como pago al operador, el balance toma lo pagado)`,
            );
            if (gastosColumna.length > 0) {
              // Coinciden pero ninguno cubre (el más cercano quedó sin T.C.
              // en esta fila): la evidencia, como siempre.
              const coinciden = pagoOp.coinciden.length;
              pendientes.push(
                `${etiqueta}: externo con ${gastosColumna.length} gasto(s) capturado(s) por $${fmtMonto(
                  gastosColumnaMxn,
                )} ADEMÁS del costo del operador (${operadorTexto}, $${costoOperadorUsd.toLocaleString(
                  'en-US',
                )} USD) — verifica que el pago al operador no esté también como gasto (se resta doble)${
                  coinciden > 0
                    ? `; ${coinciden} gasto(s) coinciden con el costo del operador`
                    : ''
                }`,
              );
            } else {
              pendientes.push(
                `${etiqueta}: costo del operador externo (${operadorTexto}) ESTIMADO — $${fmtMonto(
                  costoOperadorMxn,
                )} es el precio cotizado ($${costoOperadorUsd.toLocaleString(
                  'en-US',
                )} USD); el pago aún no está en Gastos (captúralo marcado «Es el pago al operador externo» y el balance tomará lo pagado)`,
              );
            }
          } else {
            pendientes.push(
              `${etiqueta}: costo del operador externo (${operadorTexto}) por $${costoOperadorUsd.toLocaleString(
                'en-US',
              )} USD sin TC de venta — fuera del costo MXN (captura el TC en la cotización)`,
            );
          }
        } else if ((totalSistemaUsd ?? 0) > 0) {
          if (gastosColumna.length > 0) {
            // Hay gastos de operación pero ningún costo del operador: o el
            // pago se capturó como gasto (entonces NO falta nada) o falta
            // el costo — solo la oficina lo sabe.
            pendientes.push(
              `${etiqueta}: externo sin costo del operador capturado pero con ${gastosColumna.length} gasto(s) de operación por $${fmtMonto(
                gastosColumnaMxn,
              )} (posible pago al operador) — si NO son el pago al operador, falta capturar el costo (Detalle del vuelo → Cubrir con externo → costo)`,
            );
          } else {
            pendientes.push(
              `${etiqueta}: externo sin costo del operador capturado — ganancia BRUTA (Detalle del vuelo → Cubrir con externo → costo)`,
            );
          }
        }
      }
      // Encabezado de la nota de OPERACIONES por aeropuerto ("Op CUN $x ·
      // Op MHL $y"), el formato del libro manual del cliente; lo que no se
      // pudo ubicar sale como "Op (sin aeropuerto)". Solo si hay operación
      // por aeropuerto (el costo del operador externo es su propia línea).
      if ((opMxn ?? 0) > 0 && opPorAeropuerto.size > 0) {
        const orden = (k: string) => {
          const i = iatasRuta.indexOf(k);
          return i < 0 ? 999 : i;
        };
        const partes = [...opPorAeropuerto.entries()]
          .filter(([, m]) => m > 0)
          .sort((a, b) => orden(a[0]) - orden(b[0]))
          .map(([k, m]) => `Op ${k || '(sin aeropuerto)'} $${fmtMonto(m)}`);
        if (partes.length) opDetalle.unshift(partes.join(' · '));
      }
      // Provisión AFAC (X) = tarifa USD/hr × TC de costos × horas COBRADAS —
      // solo si el avión tiene la config Y hay TC Y hay horas cobradas.
      const X =
        permisoAfacUsdHr != null && z != null && D > 0
          ? round2(permisoAfacUsdHr * z * D)
          : null;
      // Y sin combustible (26-ago-2026): el gas resta en su hoja mensual.
      const Y = round2(
        (opMxn ?? 0) + (pilotoMxn ?? 0) + (otrosMxn ?? 0) + (X ?? 0),
      );

      // ----- Bloque INDICADORES USD e IVA -----
      // AE (costo USD de la fila) = Σ de cada gasto en dólares
      // (`sumarUsd`, regla del reparto: tc_gasto → oficial del día →
      // respaldo) + la provisión AFAC en dólares (tarifa USD/hr × horas
      // cobradas: X ÷ z sin el redondeo de los pesos). Hasta el 0.0.97 era
      // Y ÷ z. Sin ningún T.C. para algún gasto, vacío (como antes sin z).
      const AE = costoUsdOk
        ? round2(costoUsd + (X != null ? round2(permisoAfacUsdHr! * D) : 0))
        : null;
      const AF = AE != null ? AE / 1.16 : null;
      const AG = AE != null && AF != null ? AE - AF : null;
      // IVA PAGADO MXN (AH) NO cambia: sigue siendo el IVA de los pesos del
      // vuelo (Y ÷ z ÷ 1.16 × z, la fórmula del Excel del cliente). Se arma
      // con las variables de antes para que su número sea byte a byte el del
      // 0.0.97 (AJ = M − AH tampoco se mueve).
      const AEz = z != null ? Y / z : null;
      const AFz = AEz != null ? AEz / 1.16 : null;
      const AGz = AEz != null && AFz != null ? AEz - AFz : null;
      const AH = AGz != null && z != null ? AGz * z : null;
      // Fila SIN participación en la venta (compartida con tramos que no
      // participan): remanente/ganancia serían "−costos" y se leerían como
      // pérdida falsa — van vacíos (los costos sí suman). Una compartida CON
      // parte (regla B) sí cierra contra su parte de la venta.
      const AI = conParte ? round2((L ?? 0) - Y) : null;
      const AJ = conParte ? round2((M ?? 0) - (AH ?? 0)) : null;
      // Comisión del vendedor — REGLA A (28-ago tarde): es INGRESO DE
      // VUELATOUR "como un extra" (particionIngresoVuelo la deja fuera de la
      // venta del avión) y su PAGO al vendedor es egreso de VuelaTour: ambos
      // viven apareados en "Otros movimientos" del Balance general. El
      // libro por avión NI la cobra NI la descuenta: la columna AK queda
      // vacía en toda fila (el campo se conserva por compatibilidad de
      // shape con pyservices) y la ganancia es el remanente tal cual.
      // (Antes: AK = comisión × K restaba aquí y 0 en cancelados; ahora no
      // aplica en ningún estado.)
      const AK: number | null = null;
      // COMISIONES (6-oct-2026, API 0.0.65): desde la vigencia, la ganancia
      // es el remanente MENOS lo que el avión absorbe (banco + pago REAL del
      // vendedor desde el 0.0.74, invariante 61); null = sin comisiones
      // (celda vacía, ganancia = remanente). AK sigue null por
      // compatibilidad: la columna nueva viaja aparte.
      const comisionesMxn =
        comisiones != null && comisiones.total_mxn !== 0
          ? comisiones.total_mxn
          : null;
      const AL =
        AI != null && comisionesMxn != null ? round2(AI - comisionesMxn) : AI;
      // Ganancia USD con respaldo de TC (verificación 26-ago): un vuelo sin
      // z (traslado sin cotizar con gastos MXN) aportaba su AL a
      // ganancia_mxn pero desaparecía de ganancia_usd — la utilidad USD de
      // la cascada (base del reparto) quedaba inflada en silencio. Misma
      // cadena que la conversión de gastos: z ?? tcPromedio.
      const tcGanancia = z ?? tcPromedio;
      // `balance.comisiones_usd` (0.0.66): lo que la fila RESTÓ, en USD. Se
      // suma al publicar la fila (abajo). Sin comisiones en pesos o sin
      // ganancia USD (fila sin parte o costo sin dólares), 0: la fila no
      // restó nada.
      //  - Con K (lo normal): la cifra del reparto para este vuelo
      //    (`comisionesDelVuelo(...).total_usd`; MXN y USD salen del mismo
      //    recorrido y difieren por centavos de redondeo mientras el T.C. de
      //    costos y el de cada cobro sean el K, como en prod).
      //  - SIN K (revisión 7-oct-2026): el util no puede llevar las dos
      //    monedas por el mismo camino — un pago del vendedor en USD sin
      //    tc_gasto no llega a pesos (`vendedor_sin_tc`, pendiente) y uno en
      //    MXN sin tc_gasto no llega a dólares; un cobro sin T.C. propio
      //    solo llega a una de las dos —, así que su `total_usd` podía traer
      //    dinero que la fila NO restó e inflar «antes de comisiones» del
      //    general. La fila restó `comisionesMxn` en pesos: aquí va
      //    comisionesMxn ÷ el T.C. de la ganancia (null sin ningún T.C.: la
      //    ganancia USD de la fila queda vacía).
      const comisionesUsdFila: number | null =
        comisiones == null || comisionesMxn == null || !conParte || AE == null
          ? 0
          : K != null
            ? comisiones.total_usd
            : tcGanancia != null
              ? round2(comisionesMxn / tcGanancia)
              : null;
      // GANANCIA USD (AM), regla B del 19-oct-2026 (API 0.0.98, invariante
      // 96): venta del avión en dólares − costo USD gasto por gasto (AE) −
      // comisiones en dólares. Hasta el 0.0.97 era la ganancia en pesos ÷ z,
      // así que cada gasto quedaba al T.C. de costos del vuelo y la columna
      // no cuadraba con Pagos a socios (que convierte cada gasto con su
      // propio T.C.). La venta solo cuenta si la fila tiene pesos (L): sin
      // K tampoco la cuenta la ganancia en pesos y el USD es su reflejo.
      // Sin ningún T.C. en el libro (`tcGanancia` null) la ganancia USD queda
      // vacía, como siempre: un costo convertido con el oficial del día no
      // puede dar una ganancia que omite la venta.
      const AM =
        conParte &&
        tcGanancia != null &&
        AE != null &&
        comisionesUsdFila != null
          ? round2((L != null ? (I ?? 0) : 0) - AE - comisionesUsdFila)
          : null;
      const AN = AE != null && O != null && O > 0 ? AE / O : null;
      const AO = AN != null ? AN / 1.16 : null;
      // Y=0 (fila compartida sin gastos sellados a este avión aún) daría un
      // 0 falso que contamina el promedio COSTO X HORA del periodo.
      if (AN != null && Y > 0) anValues.push(AN);

      // ----- Bloque STATUS DE COBROS -----
      // MULTI-AVIÓN (regla B, verificación 28-ago): cada parcialidad y su
      // comisión bancaria viajan en la fila con la PARTE DE ESTA FILA —
      // fuente única `parteFilaDeCobro` (la misma del Libro Dinero): la
      // parte del AVIÓN del depósito (× factor de la partición) repartida
      // por tramo + TODA la parte de VuelaTour en la fila que reporta. Así
      // la fila cuadra consigo misma (su total_cotizacion = su parte de la
      // venta + la parte VuelaTour que reporta) y Σ entre libros == el
      // depósito real — cobrado_real_mxn y comision_banco_mxn del
      // consolidado no cuentan dos veces el mismo depósito. (Antes el
      // depósito ENTERO se repartía por factor, VuelaTour incluido, y la
      // fila que reporta no cerraba: #132 caso de la verificación.) Con un
      // solo avión el helper devuelve el monto tal cual. Sin participación
      // (factor 0) la fila no lista cobros (la venta no vive aquí).
      const parteFila = (montoVuelo: number): number =>
        parteFilaDeCobro(montoVuelo, p, part, aircraftId, reporta, cancelado);
      // Texto del método en multi-avión: qué lleva esta fila del cobro.
      // `textoParteFila` (sin el « · » inicial) es también la `parte` de
      // `cobrado_con`, que la pone AL FINAL de la línea.
      const textoParteFila = multiAvion
        ? `parte de esta fila (${pctTexto} de la venta del avión${
            p != null && !cancelado && p.total_usd > 0 && p.vuelatour_usd > 0
              ? reporta
                ? ' + ingreso VuelaTour'
                : '; el ingreso VuelaTour va en la fila que reporta'
              : ''
          })`
        : null;
      const sufijoParteFila =
        textoParteFila != null ? ` · ${textoParteFila}` : '';
      let cobroSinTc = 0;
      let comisionSinTc = 0;
      // Depósitos REALES del vuelo entero en MXN (sin repartir): red de
      // seguridad de "pagado completo" contra el total del cliente.
      let cobradoRealVueloMxn = 0;
      // Insumos de la nota de cada parcialidad, alineados con `cobrosOut`:
      // la línea se vuelve a armar con bruto · comisión · neto de la fila
      // cuando el vuelo cae en la vigencia de las comisiones (abajo, ya con
      // el centavo de la última línea absorbido).
      const notaDeCobro: Array<{
        metodo_etiqueta: string | null;
        cuenta: string | null;
        registro: string | null;
        pct: number | null;
      }> = [];
      const cobrosOut: BalanceAvionCobroPayload[] = (
        conParte ? vCobros : []
      ).map((c) => {
        const monto = num(c.monto) ?? 0;
        // TC del cobro: el propio; si no, el de venta (K).
        const tcCobro = pos(c.tc_usd_mxn) ?? K;
        let mxn: number | null;
        if (c.moneda === 'MXN') {
          mxn = round2(monto);
        } else {
          mxn = tcCobro != null ? round2(monto * tcCobro) : null;
        }
        if (mxn == null) cobroSinTc += 1;
        else cobradoRealVueloMxn += mxn;
        // Comisión bancaria (punto 9 del cliente, 28-ago): viene en la
        // MONEDA del cobro; MXN directo, USD × TC del cobro; sin TC → null
        // (jamás se suma en falso — se avisa en pendientes).
        const comision = pos(c.comision_banco_monto);
        let comisionMxn: number | null = null;
        if (comision != null) {
          comisionMxn =
            c.moneda === 'MXN'
              ? round2(comision)
              : tcCobro != null
                ? round2(comision * tcCobro)
                : null;
          if (comisionMxn == null) comisionSinTc += 1;
        }
        // CÓMO SE COBRÓ (6-oct-2026, API 0.0.60; ADITIVOS al final):
        // etiqueta humana del método (con el MISMO sufijo de parte que
        // `metodo` en multi-avión), quién registró el cobro y la línea ya
        // armada por la fuente única `etiquetaCobradoCon` — pyservices solo
        // la pinta (nota de la celda «COBRO n»).
        const cuenta = c.cuenta_destino?.trim() || null;
        const registro = nombreDeRelacionUsuario(c.registro);
        // Un cobro con utilidades del socio dice «Utilidades del socio
        // (Nombre)», no «Otro» (invariante 143).
        const metodoEtiquetaBase = c.metodo_cobro
          ? (c.etiqueta_utilidades ?? etiquetaMetodoCobro(c.metodo_cobro))
          : null;
        notaDeCobro.push({
          metodo_etiqueta: metodoEtiquetaBase,
          cuenta,
          registro,
          pct: pos(c.comision_banco_pct),
        });
        return {
          fecha: diaCancun(c.fecha_cobro),
          monto_mxn: mxn != null ? parteFila(mxn) : null,
          metodo: multiAvion
            ? `${c.metodo_cobro ?? '—'}${sufijoParteFila}`
            : (c.metodo_cobro ?? null),
          comision_mxn: comisionMxn != null ? parteFila(comisionMxn) : null,
          cuenta,
          metodo_etiqueta: multiAvion
            ? `${c.etiqueta_utilidades ?? etiquetaMetodoCobro(c.metodo_cobro)}${sufijoParteFila}`
            : metodoEtiquetaBase,
          registro,
          cobrado_con: etiquetaCobradoCon({
            metodo_etiqueta: metodoEtiquetaBase,
            cuenta,
            registro,
            parte: textoParteFila,
          }),
        };
      });
      cobradoRealVueloMxn = round2(cobradoRealVueloMxn);
      // Lo cobrado REAL (parcialidades tal cual — la parte de esta fila en
      // multi-avión) vs lo que cuenta para el AVIÓN (regla 28-ago): el cobro
      // se prorratea con el factor de la partición (venta del avión / total
      // del cliente) — la parte de TUAS/extras/pernocta/comisión cobrada es
      // ingreso de VuelaTour, no del avión. Con el vuelo pagado completo y
      // el mismo TC, cobradoMxn == L.
      // MULTI-AVIÓN (verificación 28-ago): cobrado_real_mxn sale de UNA
      // sola partición del MXN real del VUELO (`parteFilaDeCobro` sobre el
      // total depositado: parte del avión por tramo + VuelaTour en la fila
      // que reporta; Σ entre libros == depósitos reales exacto), no de la
      // suma de las partes por cobro (tres cobros de $33.33 al 50 % daban
      // $50.01 / $49.98 contra $50.00 / $49.99 del vuelo). El centavo de
      // diferencia contra las líneas por cobro se absorbe en la última
      // línea convertible para que las parcialidades listadas SUMEN
      // cobrado_real_mxn. En vuelos de un solo avión no cambia nada.
      // NOTA: cobrado_mxn (parte del avión) viaja por USD (cobrosEnUsd →
      // cobradoParteAvion → parteAvion → × K) y cobrado_real_mxn por MXN
      // (depósitos → parteFilaDeCobro): en filas repartidas difieren — la
      // fila que reporta lleva además lo cobrado de VuelaTour — y pueden
      // diferir centavos aun sin parte VuelaTour; son dos caminos distintos
      // a propósito (uno es "cuánto es del avión", el otro "cuánto entró al
      // banco por esta fila").
      const cobradoRealMxn = conParte ? parteFila(cobradoRealVueloMxn) : 0;
      {
        const sumaLineas = round2(
          cobrosOut.reduce((acc, c) => acc + (c.monto_mxn ?? 0), 0),
        );
        const delta = round2(cobradoRealMxn - sumaLineas);
        if (Math.abs(delta) >= 0.005) {
          const ultima = [...cobrosOut]
            .reverse()
            .find((c) => c.monto_mxn != null);
          if (ultima)
            ultima.monto_mxn = round2((ultima.monto_mxn ?? 0) + delta);
        }
      }
      // LO QUE ENTRÓ (6-oct-2026, API 0.0.65; vuelos en la vigencia de las
      // comisiones): cada parcialidad gana `neto_mxn` (bruto − comisión
      // bancaria de ESTA fila) y su nota empieza con «Bruto … · comisión
      // banco … · neto …»; COBRADO REAL de la fila = Σ netos (la celda es la
      // SUMA de las COBRO n). Lo COBRADO AL AVIÓN (cobrado_mxn), el por
      // cobrar y la red de «pagado completo» siguen en BRUTO: la comisión no
      // es deuda del cliente — la absorbe la columna COMISIONES.
      let cobradoRealFilaMxn = cobradoRealMxn;
      if (reglaComisiones) {
        let sumaNetos = 0;
        cobrosOut.forEach((c, idx) => {
          const neto =
            c.monto_mxn != null
              ? round2(c.monto_mxn - (c.comision_mxn ?? 0))
              : null;
          if (
            c.monto_mxn != null &&
            neto != null &&
            c.comision_mxn != null &&
            c.comision_mxn > 0
          ) {
            const d = notaDeCobro[idx];
            c.cobrado_con = etiquetaCobradoCon({
              metodo_etiqueta: d.metodo_etiqueta,
              cuenta: d.cuenta,
              registro: d.registro,
              parte: textoParteFila,
              comision: {
                bruto_mxn: c.monto_mxn,
                comision_mxn: c.comision_mxn,
                pct: d.pct,
                neto_mxn: neto,
              },
            });
          }
          c.neto_mxn = neto;
          if (neto != null) sumaNetos += neto;
        });
        cobradoRealFilaMxn = round2(sumaNetos);
      }
      // Parte del AVIÓN de lo cobrado: la MISMA fuente que el reparto a
      // socios (cobrosEnUsd con K de respaldo → cobradoParteAvion) y UNA
      // sola conversión a MXN. Antes se redondeaba dos veces (Σ round2(cobro
      // × TC) × factor → round2) y ~17% de los vuelos pagados completos
      // quedaban con POR COBRAR $0.01 en rojo junto a "Cobrado". Sin K o sin
      // partición cae al prorrateo del MXN real.
      // MULTI-AVIÓN: la parte del avión (del vuelo entero) se reparte con
      // parteAvion — la venta y lo cobrado se reparten POR SEPARADO (cada
      // uno con Σ exacta entre libros) y el por cobrar de la fila se deriva
      // de ellos, así la identidad por fila "por cobrar = venta − cobrado"
      // es exacta y Σ por cobrar entre libros == por cobrar del vuelo (el
      // centavo impar cae en la fila del principal por el residuo mayor).
      // Ej. #105 (50/50): venta 2,175 → 1,087.50 / 1,087.50; cobrado
      // 2,171.43 → 1,085.72 (principal) / 1,085.71; por cobrar 3.57 →
      // 1.78 (principal) / 1.79.
      let cobradoMxn: number;
      if (cobrosCancelado != null) {
        // CANCELADO: la venta ES lo cobrado — 100 % del avión, sin partición
        // ni tope. En MXN se toma L (la misma venta re-expresada al TC de
        // venta) para que venta − cobrado == por cobrar == 0 exacto — el
        // mismo criterio que la red de seguridad de "pagado completo"; los
        // depósitos tal cual siguen en cobrado_real_mxn. Sin K (venta MXN
        // vacía) caen los pesos reales.
        cobradoMxn = L ?? cobradoRealMxn;
      } else if (K != null && p != null) {
        const cobradoAvionUsd = parteAvion(
          cobradoParteAvion(cobrosEnUsd(vCobros, K, kCapturado).total_usd, p),
        );
        cobradoMxn = round2(cobradoAvionUsd * K);
      } else {
        cobradoMxn = round2(cobradoRealMxn * (ventaFactor ?? 1));
      }
      // Red de seguridad: pagado COMPLETO (lo depositado del VUELO == total
      // del cliente al centavo) → la parte del avión es L EXACTO (la de esta
      // fila), sin flotante. Solo con precio (> 0): sin cotización, 0 == 0
      // no es "pagado".
      if (
        L != null &&
        totalCotizacionVueloMxn != null &&
        totalCotizacionVueloMxn > 0 &&
        Math.abs(cobradoRealVueloMxn - totalCotizacionVueloMxn) <= 0.01
      ) {
        cobradoMxn = L;
      }
      // CANCELADO: nada queda por cobrar (lo no retenido no es venta). El
      // status reutiliza los rótulos que pyservices ya colorea ('Cobrado'
      // en verde / '—'); la columna ESTADO va en rojo y la fila lleva la
      // bandera `cancelado`.
      // POR COBRAR = venta − cobrado TAL CUAL (semántica del libro): puede
      // ser NEGATIVO y eso es información — sobrecobro, o cobros en un vuelo
      // sin TC / sin precio (venta MXN vacía con depósitos reales). El
      // max(0, …) que se introdujo con el multi-avión ocultaba ese negativo
      // en vuelos de UN avión (regresión, verificación 28-ago); en filas
      // repartidas un −$0.01 por el reparto de centavos por separado (venta
      // vs cobrado) es raro y se deja tal cual (la identidad por fila manda).
      const porCobrarMxn =
        cobrosCancelado != null ? 0 : round2((L ?? 0) - cobradoMxn);
      const porCobrarUsd =
        cobrosCancelado != null
          ? 0
          : K != null
            ? round2(porCobrarMxn / K)
            : null;
      const statusCobro =
        cobrosCancelado != null
          ? vCobros.length > 0
            ? 'Cobrado'
            : '—'
          : v.cobrado === true
            ? 'Cobrado'
            : vCobros.length > 0
              ? 'Parcial'
              : (L ?? 0) > 0
                ? 'Pendiente'
                : '—';

      // ----- Pendientes de captura por vuelo (lista generosa) -----
      // (`cancelado` se define arriba: lo usa el bloque VENTA.)
      const yaVolo = v.estado === 'EN_VUELO' || v.estado === 'COMPLETADO';
      // Cliente INTERNO: venta $0 es lo esperado (operación propia) — no se
      // regaña por cotización/cobranza; los pendientes OPERATIVOS (tacos,
      // gas, TC) siguen aplicando igual.
      const esClienteInterno =
        v.cliente_id != null && clientesInternos.has(v.cliente_id);
      // Los avisos de COTIZACIÓN y COBRANZA son del VUELO (no del tramo):
      // salen una sola vez, en la fila del avión que REPORTA
      // (`avionQueReporta`: el principal si participa; si su único tramo se
      // canceló y el regreso lo voló otro, ese otro) — la fila compartida
      // (regla B) lleva su parte de la venta y sus cobros, pero repetir el
      // mismo aviso en dos libros era ruido en el general, y un principal
      // con factor 0 gritaba "sin cotización"/"sin cobros" por una venta
      // que vive en otro libro.
      if (
        (totalSistemaUsd ?? 0) === 0 &&
        D === 0 &&
        !cancelado &&
        !esClienteInterno &&
        reporta
      ) {
        pendientes.push(
          `${etiqueta}: sin cotización — montos de venta en $0 (¿traslado/servicio o falta cotizar?)`,
        );
      }
      // Partición del ingreso (regla 28-ago): si el desglose no cuadra, la
      // fila lleva el total completo (no se inventa dinero) y se grita; sin
      // snapshot v1.3 la partición se estima con las columnas persistidas.
      if (pPrecio != null && pPrecio.inconsistente && reporta) {
        pendientes.push(
          `${etiqueta}: el desglose de la cotización no cuadra con el total — la fila lleva el total completo; revisar la cotización`,
        );
      }
      if (
        pPrecio != null &&
        reporta &&
        pPrecio.fuente === 'columnas' &&
        pPrecio.tuas_usd +
          pPrecio.extras_usd +
          pPrecio.pernocta_usd +
          pPrecio.comision_vendedor_usd >
          0
      ) {
        pendientes.push(
          `${etiqueta}: sin desglose canónico (snapshot viejo): partición estimada con columnas`,
        );
      }
      // (CANCELADO sin cobros: L = 0 → no se regaña "sin cobros" ni "sin
      // cotización" — guards de arriba; su venta es exactamente lo retenido.)
      if ((L ?? 0) > 0 && vCobros.length === 0 && reporta) {
        pendientes.push(`${etiqueta}: sin cobros registrados`);
      }
      // CANCELADO con dinero retenido: lo que no se pudo convertir se grita
      // (la venta de la fila es exactamente lo cobrado — un cobro fuera
      // sería venta perdida en silencio).
      if (cobrosCancelado != null && reporta) {
        if (cobrosCancelado.sin_tc_count > 0) {
          pendientes.push(
            `${etiqueta}: cancelado con ${cobrosCancelado.sin_tc_count} cobro(s) en MXN por $${fmtMonto(
              cobrosCancelado.sin_tc_mxn,
            )} sin TC (ni TC del vuelo) — FUERA de la venta retenida (captura el TC del cobro o de la cotización)`,
          );
        }
        if (I != null && I > 0 && K == null) {
          pendientes.push(
            `${etiqueta}: cancelado con $${I.toLocaleString(
              'en-US',
            )} USD retenidos sin TC de venta — venta MXN vacía (captura el TC en la cotización)`,
          );
        }
      }
      if (comisionSinTc > 0 && reporta) {
        pendientes.push(
          `${etiqueta}: ${comisionSinTc} comisión(es) bancaria(s) en USD sin TC (ni TC del vuelo) — no entra al total de comisiones`,
        );
      }
      // Pago «Comisión del vendedor (avión)» absorbido en USD sin ningún
      // T.C. (13-oct-2026, API 0.0.74, invariante 61): ni tc_gasto ni T.C. de
      // venta — no se convierte a pesos ni se suma en falso: se grita (el
      // reparto sí lo resta en USD).
      if (comisiones?.vendedor_sin_tc === true && reporta) {
        pendientes.push(textoPendienteVendedorSinTc(etiqueta));
      }
      // PENDIENTE DE CAPTURA (13-oct-2026, API 0.0.74, invariante 61): vuelo
      // COMPLETADO de la vigencia con comisión cotizada y partición
      // consistente SIN pago de ninguna de las dos categorías: nadie resta
      // nada del vendedor hasta capturarlo — el texto dice cómo capturarlo
      // en cualquiera de las dos. Es el checklist que reemplaza al amarillo
      // de la provisión — no es dinero y no consulta nada nuevo. Una vez, en
      // el avión que reporta.
      if (
        calcComisiones?.vendedor_pendiente_captura === true &&
        reporta &&
        p != null
      ) {
        pendientes.push(
          textoPendienteCapturaVendedor(etiqueta, pagoVendedorUsd(p)),
        );
      }
      // «Comisión del vendedor (avión)» que NINGÚN avión carga (13-oct-2026,
      // invariante 61): vuelo fuera del universo (no completado, cancelado
      // sin cobros retenidos) o libro EXTERNOS (vuelo sin avión de la flota).
      // VuelaTour la egresa en «otros movimientos» con el motivo; aquí el
      // pendiente dice cómo corregirlo. Una vez, en el libro que reporta.
      if (reporta) {
        const nSinCargo = modoExternos
          ? contarPagosVendedor(gastosPorVuelo.get(v.id) ?? [], 'AVION')
          : calcComisiones != null && !calcComisiones.vendedor_absorbido
            ? calcComisiones.vendedor_avion_pagos_n
            : 0;
        if (nSinCargo > 0) {
          pendientes.push(
            textoPendientePagoVendedorAvionSinCargo(
              etiqueta,
              nSinCargo,
              motivoPagoVendedorAvionSinCargo({
                estado: v.estado,
                tieneAvion: !modoExternos,
              }),
            ),
          );
        }
      }
      // (El combustible ya no se vigila POR VUELO: la vigilancia es mensual
      // por avión — ver pendientes de la hoja "combustible".)
      // Tacómetro OMITIDO por la oficina (invariante 79): se DICE, nunca
      // como «pendiente» de captura — una línea por tramo de ESTE avión.
      if (!esExterno && !cancelado && !soloGastosCancelado) {
        for (const e of escalasDelAvion) {
          if (!esTramoOmitido(e)) continue;
          const texto = textoTacoOmitido({
            nombre: e.taco_omitido_por
              ? (nombresOmitio.get(e.taco_omitido_por) ?? null)
              : null,
            at: e.taco_omitido_at ?? null,
            motivo: e.taco_omitido_motivo ?? null,
          });
          pendientes.push(
            `${etiqueta}: tramo ${e.origen_iata ?? '?'}→${e.destino_iata ?? '?'} con ${texto} — no suma horas`,
          );
        }
      }
      // «Sin tacómetros» SOLO si queda algún tramo del avión sin lecturas que
      // NO esté omitido (sin tramos del avión: como siempre).
      const quedaSinLecturaNoOmitido =
        escalasDelAvion.length === 0 ||
        escalasDelAvion.some((e) => !esTramoOmitido(e));
      if (
        O == null &&
        quedaSinLecturaNoOmitido &&
        !esExterno &&
        !cancelado &&
        !soloGastosCancelado
      ) {
        pendientes.push(
          yaVolo
            ? `${etiqueta}: sin tacómetros — horas voladas vacías`
            : `${etiqueta}: sin tacómetros (vuelo aún no volado — ok si es futuro)`,
        );
      }
      if (usdSinTc > 0) {
        pendientes.push(
          `${etiqueta}: ${usdSinTc} gasto(s) en USD por $${usdSinTcMonto.toLocaleString(
            'en-US',
          )} sin ningún TC — fuera del costo MXN (captura su TC en Gastos)`,
        );
      }
      // Fecha del gasto fuera del periodo del libro (dedazos dd/mm o de
      // año, verificación 26-ago): la fila lo incluye por pertenecer al
      // vuelo, pero el reparto, el Libro Dinero y la conciliación (eje
      // fecha_gasto) lo ponen en OTRO mes — los libros del cierre divergen.
      const mesesOkDelVuelo =
        contable && vueloDiferido(v)
          ? mesesPermitidosDelVuelo(
              mesRealDeVuelo(v) ?? desde.slice(0, 7),
              mesContableDeVuelo(v),
            )
          : null;
      const fechasFuera = vGastos.filter(
        (g) =>
          // Categorías de EMPRESA (11-sep-2026): su eje YA es fecha_gasto (la
          // hoja "otros gastos" del general), igual que el reparto y el Libro
          // Dinero — no hay divergencia que gritar. El pago al vendedor (las
          // DOS categorías) sigue EXCLUIDO: desde el 0.0.74 (invariante 61)
          // su eje es el VUELO en los tres libros (balance, reparto y Libro
          // Dinero lo leen por `vuelo_id`), así que su fecha_gasto no lo
          // mueve de mes en ninguno.
          !CAT_FUERA_DEL_AVION.has(g.categoria) &&
          g.fecha_gasto != null &&
          (g.fecha_gasto < desde || g.fecha_gasto > hasta) &&
          // CIERRE DE MES (invariante 89): un vuelo DIFERIDO acepta gastos
          // de su mes real y de su mes contable (el MISMO candado de
          // `candadoMesDelVuelo`): no es «fuera del periodo».
          !(mesesOkDelVuelo?.includes(g.fecha_gasto.slice(0, 7)) ?? false),
      );
      if (fechasFuera.length > 0) {
        pendientes.push(
          `${etiqueta}: ${fechasFuera.length} gasto(s) con fecha (${fechasFuera
            .map((g) => g.fecha_gasto)
            .join(
              ', ',
            )}) FUERA del periodo del libro — corrige la fecha en Gastos o el reparto/Libro lo contarán en otro mes`,
        );
      }
      if (cobroSinTc > 0 && reporta) {
        pendientes.push(
          `${etiqueta}: ${cobroSinTc} cobro(s) en USD sin TC (ni TC del vuelo) — parcialidad vacía en MXN`,
        );
      }
      // Horas voladas > horas cobradas: NOTA INFORMATIVA (regla del cliente,
      // 11-sep-2026). Antes era un pendiente que exigía "recotizar con las
      // horas reales" en cuanto la diferencia pasaba de 0.01 hr; el cliente
      // aclaró que cobrar HORAS CERRADAS es lo normal (se cobran 4.0 y se
      // vuelan 4.3), así que el aviso gritaba en casi todos los vuelos y
      // tapaba los pendientes que sí hay que atender. Ahora solo se anota
      // cuando la diferencia pasa de MEDIA HORA (`UMBRAL_HORAS_INFORMATIVO`)
      // y el texto dice explícitamente que es informativo: nadie tiene que
      // recotizar. Solo aplica con cotización (D>0; sin cotización ya sale su
      // propio pendiente) y con cliente NO interno (interno no cobra).
      // Horas de TODO el viaje (todas las matrículas) contra las horas
      // cobradas COMPLETAS del vuelo (horasCobrablesVuelo, sin el factor
      // multi-avión — D es solo la parte de este avión): en vuelos
      // multi-avión comparar solo los tramos de este avión dejaba ciega la
      // nota (ida 1.4 + regreso 1.5 = 2.9 hr > 2.4 cobradas y nadie lo
      // anotaba). Solo en la fila del avión que reporta. Tramos activos
      // (vEscalas): un tramo cancelado no voló.
      let horasViaje: number | null = null;
      for (const e of vEscalas) {
        const s = num(e.taco_salida);
        const l = num(e.taco_llegada);
        if (s == null || l == null) continue;
        const h = l - s;
        if (h <= 0) continue;
        horasViaje = (horasViaje ?? 0) + h;
      }
      if (
        horasCobrablesVuelo > 0 &&
        horasViaje != null &&
        horasViaje - horasCobrablesVuelo > UMBRAL_HORAS_INFORMATIVO &&
        !esClienteInterno &&
        reporta
      ) {
        pendientes.push(
          `${etiqueta}: voló ${horasViaje.toFixed(2)} hr y se cobraron ${horasCobrablesVuelo.toFixed(
            2,
          )} (diferencia ${(horasViaje - horasCobrablesVuelo).toFixed(2)} hr) — solo informativo`,
        );
      }
      // (Regla B, 28-ago tarde: la fila COMPARTIDA ya lleva su parte de la
      // venta, así que sus costos de columnas SÍ restan contra ella — el
      // antiguo aviso "costos que no restan en ninguna utilidad" ya no
      // aplica.)
      // Gasto asignado a un avión que NO vuela ningún tramo del vuelo: no
      // aparecería en NINGÚN balance (regla sagrada: el dinero jamás
      // desaparece en silencio). Solo se evalúa en la fila del avión que
      // reporta para no duplicar el aviso. En EXTERNOS no aplica: la fila
      // carga TODOS los gastos del vuelo (la nota señala el avión sellado).
      // Aviones del vuelo CON tramos cancelados (un gasto ligado a un tramo
      // cancelado es de ese avión — contrato de `avionDelGasto`).
      if (reporta && !modoExternos) {
        const avionesDelVuelo = new Set(
          [v.aeronave_id, ...vEscalasTodas.map((e) => e.aeronave_id)].filter(
            (x): x is string => x != null,
          ),
        );
        for (const g of gastosPorVuelo.get(v.id) ?? []) {
          // El pago al vendedor (las DOS categorías, invariantes 31 y 61) vive
          // en «otros movimientos» del general o en la columna COMISIONES por
          // el VUELO, con CUALQUIER avión sellado (el avión es solo
          // referencia): tras un cambio de avión del vuelo este aviso diría
          // en falso «así no aparece en ningún balance».
          if (categoriaEsPagoVendedor(g.categoria)) continue;
          const avionG = avionDelGastoV(g);
          if (avionG != null && !avionesDelVuelo.has(avionG)) {
            pendientes.push(
              `${etiqueta}: gasto ${etiquetaCategoriaGasto(g.categoria)} por $${(
                num(g.monto) ?? 0
              ).toLocaleString('es-MX')} ${g.moneda ?? ''} asignado a ${
                matriculaPorAvion.get(avionG) ?? 'otro avión'
              }, que no vuela ningún tramo de este vuelo — corregir el avión del gasto (así no aparece en ningún balance)`,
            );
          }
        }
      }

      // Fila "solo gastos" SIN nada que mostrar en sus columnas (sus gastos
      // fueron a una hoja aparte — permisos/indirectos/combustible): no se
      // pinta una fila vacía; los pendientes de arriba se conservan.
      if (
        soloGastosCancelado &&
        Y === 0 &&
        opDetalle.length === 0 &&
        pilotoDetalle.length === 0 &&
        otrosDetalle.length === 0
      ) {
        continue;
      }
      comisionesUsdPeriodo += comisionesUsdFila ?? 0;
      const cliente = v.cliente_id
        ? (clientePorId.get(v.cliente_id) ?? null)
        : null;
      filasVuelo.push({
        // CLAVE del libro: SOLO el folio del sistema «#364» (23-oct-2026,
        // invariante 106; fuente única `claveLibro`). El cliente, la fecha,
        // la ruta y el consecutivo van en sus columnas; el ID por cliente
        // («beh05-011026», invariante 68) vive solo en el panel.
        clave: claveLibro({ folio }),
        // Id del vuelo (verificación 28-ago): el consolidado de flota
        // deduplica con él el conteo de VUELOS (un multi-avión es una fila
        // por libro). pyservices no lo pinta.
        vuelo_id: v.id,
        folio,
        cliente,
        // CONSECUTIVO del vuelo dentro de su cliente (invariante 106): null
        // sin la migración o si el lector no pudo leer (todo o nada).
        consecutivo_cliente: consecutivosCliente.get(v.id) ?? null,
        estado: v.estado,
        // Bandera explícita (28-ago tarde): venta = cobros retenidos, sin
        // partición ni "por cobrar"; pyservices puede rotularla.
        cancelado,
        // Fila que solo carga los gastos de un tramo cancelado de este
        // avión en un vuelo ajeno (factor 0; ver la consulta de arriba).
        solo_gastos_tramo_cancelado: soloGastosCancelado || undefined,
        es_externo: esExterno,
        operador_externo: esExterno ? operadorExterno : null,
        fecha: diaCancun(v.fecha_vuelo),
        // Llave interna de orden cronológico (salida planeada de los tramos
        // de ESTE avión): el consolidado de flota ordena con ella — no se
        // pinta en el Excel.
        orden_ts: new Date(ordenTsPorVuelo.get(v.id) ?? 0).toISOString(),
        fecha_fin:
          diaCancun(v.fecha_traslado_final) !== diaCancun(v.fecha_vuelo)
            ? diaCancun(v.fecha_traslado_final)
            : null,
        ruta,
        // Participación de este avión en la venta del vuelo (regla B):
        // 1 en vuelos de un solo avión; fracción en multi-avión.
        participacion: factor,
        multi_avion: multiAvion,
        participacion_fuente: part?.fuente ?? 'unico',
        horas_cobradas: round2(D),
        tarifa_usd: r2(E),
        iva_hr_usd: G,
        total_usd: I, // venta del AVIÓN (parte de este avión): tiempo + ajuste + IVA proporcional (regla 28-ago)
        iva_usd: J,
        tc_venta: K,
        tc_venta_oficial: kOficial,
        // Fuente y día real del TC oficial de referencia (open.er-api /
        // BCE) cuando la cotización no trae TC — la celda del Excel lo dice.
        tc_venta_oficial_fuente: kDetalle
          ? fuenteTcLegible(kDetalle.fuente)
          : undefined,
        tc_venta_oficial_fecha: kDetalle?.fecha_dato,
        total_mxn: L,
        iva_mxn: M,
        subtotal_mxn: N,
        // Total del CLIENTE y partición (informativos, regla 28-ago):
        // total_usd + otros_ingresos_usd == total_cotizacion_usd — salvo en
        // CANCELADO (total_usd = cobros retenidos, otros_ingresos_usd = 0;
        // la cotización viaja solo como referencia).
        total_cotizacion_usd: totalCotizacionUsd,
        total_cotizacion_mxn: totalCotizacionMxn,
        venta_factor: ventaFactor,
        otros_ingresos_usd: otrosIngresosUsd,
        // TUA pagado (solo nota; null si no hubo).
        tua_pagado_mxn:
          tuaPagadoMxn != null && round2(tuaPagadoMxn) !== 0
            ? round2(tuaPagadoMxn)
            : null,
        tiempo_vuelo: O,
        taco_inicio: P,
        taco_inicio_obs: escalasDelAvion
          .filter((e) => (e.taco_salida_obs ?? '').trim().length > 0)
          .map((e) => obsLinea(e, 'salida')),
        taco_fin_obs: escalasDelAvion
          .filter((e) => (e.taco_llegada_obs ?? '').trim().length > 0)
          .map((e) => obsLinea(e, 'llegada')),
        taco_fin: Q,
        salto_taco_interno: saltoInterno != null,
        salto_taco_interno_detalle: saltoInterno,
        // Combustible fuera de la fila (hoja mensual "combustible"): los
        // campos gas_* se conservan en el contrato (py viejo los ignora).
        gas_mxn: null,
        gas_litros: null,
        gas_precio_litro: null,
        op_mxn: r2(opMxn),
        piloto_mxn: r2(pilotoMxn),
        otros_mxn: r2(otrosMxn),
        gas_detalle: [],
        op_detalle: opDetalle,
        piloto_detalle: pilotoDetalle,
        otros_detalle: otrosDetalle,
        // Vínculos gasto → celda (invariante 72): ANTES de
        // `permiso_afac_mxn` (comisiones.spec congela las últimas llaves).
        op_vinculos: opVinculos,
        piloto_vinculos: pilotoVinculos,
        otros_vinculos: otrosVinculos,
        // Costo del operador externo ESTIMADO (5-nov-2026, invariante 117):
        // ANTES de `permiso_afac_mxn` por la misma razón.
        costo_operador_estimado: costoOperadorEstimado,
        permiso_afac_mxn: X,
        // Tarifa del avión en CADA fila (12-oct-2026, invariante 53): la
        // hoja de la flota escribe PERMISO AFAC como fórmula por fila.
        permiso_afac_usd_hr: permisoAfacUsdHr,
        costo_total_mxn: Y,
        tc_costos: z,
        costo_usd: r2(AE),
        costo_usd_siva: r2(AF),
        iva_pagado_usd: r2(AG),
        iva_pagado_mxn: r2(AH),
        remanente_mxn: AI,
        dif_iva_mxn: AJ,
        comision_vendedor_mxn: AK,
        ganancia_mxn: AL,
        ganancia_usd: AM,
        costo_hr_usd: r2(AN),
        costo_hr_usd_siva: r2(AO),
        // Fila sin participación en la venta: el status de cobro pertenece
        // a la venta (vive en otro balance) — mostrarlo aquí despistaba
        // ("Cobrado" con venta vacía). Con parte (regla B) el status es el
        // mismo del principal (derivado de los mismos cobros del vuelo).
        status_cobro: conParte ? statusCobro : '—',
        cobros: cobrosOut,
        cobrado_mxn: cobradoMxn,
        cobrado_real_mxn: cobradoRealFilaMxn,
        por_cobrar_mxn: porCobrarMxn,
        por_cobrar_usd: porCobrarUsd,
        // GANANCIA USD ANTES DE COMISIONES (19-oct-2026, API 0.0.98,
        // ADITIVA): con la ganancia USD gasto por gasto, pyservices ya no
        // puede derivarla de los pesos; la manda el API (AM + lo que la fila
        // restó de comisiones en dólares). Solo en filas con comisiones.
        ...(comisiones != null
          ? {
              ganancia_antes_comisiones_usd:
                AM != null ? round2(AM + (comisionesUsdFila ?? 0)) : null,
            }
          : {}),
        // FACTURA VUELATOUR (30-sep-2026, ADITIVO al final): es del VUELO —
        // la misma etiqueta en todas sus filas (multi-avión, CANCELADO,
        // «solo gastos»); pyservices la pinta al final de STATUS DE COBROS.
        // Desde el 13-oct-2026 (invariante 60) puede decir «Pendiente de
        // factura» / «No lleva factura» según los cobros del vuelo y `null`
        // = sin cobros: FUENTE ÚNICA `etiquetasFacturaDeVuelos`, sin lógica
        // aquí.
        factura_vuelatour: facturaPorVuelo.get(v.id) ?? null,
        // EXTENSIÓN DE HORARIO pagada (1-oct-2026, ADITIVO al final): solo
        // nota, como el TUA. La llave SOLO viaja con extensión ≠ 0 — sin
        // extensiones la fila es byte-idéntica al 0.0.46.
        ...(extensionPagadaMxn != null && round2(extensionPagadaMxn) !== 0
          ? { extension_pagada_mxn: round2(extensionPagadaMxn) }
          : {}),
        // COMISIONES A CARGO DEL AVIÓN (6-oct-2026, API 0.0.65, ADITIVOS al
        // final): SOLO en filas de un avión con parte de la venta que llevan
        // COMISIONES (`lleva_comisiones`): las de la vigencia y, desde el
        // 0.0.74 (13-oct-2026, invariante 61), también las ANTERIORES a ella
        // que absorben un pago «Comisión del vendedor (avión)» (ahí
        // `comision_banco_avion_mxn` vale 0); sin eso la fila es
        // byte-idéntica. `comision_vendedor_prov_mxn` viaja en 0 (compat de
        // forma; ya no hay provisión), `comision_vendedor_real_mxn` = parte
        // de ESTE avión de los gastos «(avión)» que absorbe (0 si no
        // absorbe) y `comision_vendedor_real_pagos` = cuántos absorbió (0 =
        // no absorbió aunque haya gastos: VuelaTour los paga en «otros
        // movimientos»). Es LA señal entre libros.
        ...(comisiones != null
          ? {
              comisiones_mxn: comisionesMxn,
              comisiones_detalle: comisiones.detalle,
              comision_banco_avion_mxn: comisiones.banco_mxn,
              comision_vendedor_prov_mxn: 0,
              comision_vendedor_real_mxn: comisiones.vendedor_mxn,
              comision_vendedor_real_pagos: comisiones.vendedor_absorbido
                ? comisiones.vendedor_avion_pagos_n
                : 0,
            }
          : {}),
      });
      if (snapSombra) {
        anValues.length = snapSombra.an;
        otrosIngresosPeriodoUsd = snapSombra.oi;
        comisionesUsdPeriodo = snapSombra.cu;
        pendientes.length = snapSombra.pend;
      }
    }

    // ===== CIERRE DE MES (16-oct-2026, invariante 89) =====
    // Filas SOMBRA (dinero null) y filas que VIENEN de otro mes (horas null),
    // marcas «pasará al cerrar» del mes abierto y el bloque raíz `cierre`.
    // ANTES de la cadena de tacómetros (una fila que viene ya no la corta) y
    // de los totales (suman lo que entra). Sin la migración, nada.
    const cierreLibro = contable
      ? await this.cierreDelLibro({
          desde,
          hasta,
          vuelos,
          sombraIds,
          filasVuelo,
          cobrosPorVuelo,
          tcOficialPorVuelo,
          clientesInternos,
          matriculaLibro: modoExternos ? null : matricula,
          aeronaveId: modoExternos ? null : aircraftId,
        })
      : null;
    if (cierreLibro) {
      pendientes.push(
        ...pendienteVuelosQuePasan(etiquetaAvion, cierreLibro.pasan),
      );
    }

    // ===== Saltos en la cadena de tacómetros (24-ago-2026) =====
    // Mismo amarillo que el detalle del avión en el panel: el taco INICIAL de
    // una fila debe empalmar con el taco FINAL de la fila anterior del avión
    // (filasVuelo ya viene en orden cronológico por orden_ts; las COMPARTIDO
    // traen tacos propios y entran a la cadena). Tolerancia 0.004: los
    // valores llegan de numeric y el estricto daría falsos positivos por
    // flotante; cualquier diferencia real (>= 0.01 del horómetro) marca.
    {
      // Siembra: última llegada del avión ANTES del periodo (la costura
      // entre meses es justo donde el cierre necesita la señal). El
      // horómetro solo sube → max(taco_llegada) previo = el último
      // cronológico, sin depender de ordenar por columna embebida.
      // (EXTERNOS: sin tacos, sin cadena.)
      let tacoFinPrevio: number | null =
        aircraftId != null
          ? await this.ultimaLlegadaAntesDe(aircraftId, desde)
          : null;
      for (const fila of filasVuelo) {
        if (fila.taco_inicio != null && tacoFinPrevio != null) {
          const salta = Math.abs(fila.taco_inicio - tacoFinPrevio) > 0.004;
          fila.salto_taco_inicio = salta;
          fila.salto_taco_esperado = salta ? tacoFinPrevio : null;
        }
        if (fila.taco_fin != null) {
          tacoFinPrevio = fila.taco_fin;
        } else if (fila.taco_inicio != null) {
          // Llegada sin capturar: la cadena se corta (compararse contra un
          // fin de 2+ filas atrás señalaría al vuelo equivocado; el hueco
          // real ya lo vigila la hoja de pendientes).
          tacoFinPrevio = null;
        }
      }
    }

    // ===== Totales del periodo (suma de no nulos; promedios SOLO no nulos) =====
    const sum = (f: (r: BalanceAvionVueloPayload) => number | null): number =>
      round2(filasVuelo.reduce((acc, r) => acc + (f(r) ?? 0), 0));
    const horasVoladas = sum((r) => r.tiempo_vuelo);
    const tuaPagadoPeriodo = sum((r) => r.tua_pagado_mxn ?? null);
    const extensionPagadaPeriodo = sum((r) => r.extension_pagada_mxn ?? null);
    // ¿Alguna fila de AVIÓN cae en la vigencia de las comisiones? Solo
    // entonces viajan las llaves de COMISIONES (totales y, desde el 0.0.66,
    // `balance.comisiones_usd`): sin ellas, payload byte-idéntico.
    const libroConReglaComisiones = filasVuelo.some(
      (r) => r.comisiones_detalle !== undefined,
    );
    const totales = {
      horas_cobradas: sum((r) => r.horas_cobradas),
      tiempo_vuelo: horasVoladas,
      total_mxn: sum((r) => r.total_mxn),
      iva_mxn: sum((r) => r.iva_mxn),
      subtotal_mxn: sum((r) => r.subtotal_mxn),
      gas_mxn: sum((r) => r.gas_mxn),
      gas_litros: sum((r) => r.gas_litros),
      op_mxn: sum((r) => r.op_mxn),
      piloto_mxn: sum((r) => r.piloto_mxn),
      otros_mxn: sum((r) => r.otros_mxn),
      permiso_afac_mxn: sum((r) => r.permiso_afac_mxn),
      costo_total_mxn: sum((r) => r.costo_total_mxn),
      remanente_mxn: sum((r) => r.remanente_mxn),
      dif_iva_mxn: sum((r) => r.dif_iva_mxn),
      comision_vendedor_mxn: sum((r) => r.comision_vendedor_mxn),
      ganancia_mxn: sum((r) => r.ganancia_mxn),
      ganancia_usd: sum((r) => r.ganancia_usd),
      cobrado_mxn: sum((r) => r.cobrado_mxn),
      cobrado_real_mxn: sum((r) => r.cobrado_real_mxn ?? null),
      // CANCELADO: su cotización viaja en la fila solo como referencia (no se
      // cobró ni se cobrará) — fuera del total del periodo para que el pie
      // cuadre con la venta real (Σ total_mxn + otros ingresos).
      total_cotizacion_mxn: sum((r) =>
        r.cancelado ? null : (r.total_cotizacion_mxn ?? null),
      ),
      por_cobrar_mxn: sum((r) => r.por_cobrar_mxn),
      por_cobrar_usd: sum((r) => r.por_cobrar_usd),
      tc_promedio: tcPromedio != null ? round2(tcPromedio) : null,
      costo_hr_prom_usd: anValues.length
        ? round2(anValues.reduce((a, b) => a + b, 0) / anValues.length)
        : null,
      // Ingreso de VuelaTour EXCLUIDO de las filas (regla 28-ago): no suma
      // en las columnas; va a "Otros movimientos" del general.
      otros_ingresos_usd: round2(otrosIngresosPeriodoUsd),
      // TUA pagado (solo nota, regla 7): informativo, fuera de Y y de la
      // cascada. null cuando no hubo (celda vacía, no "$0").
      tua_pagado_mxn: tuaPagadoPeriodo !== 0 ? tuaPagadoPeriodo : null,
      // Comisiones bancarias convertibles de los cobros de las filas.
      comision_banco_mxn: round2(
        filasVuelo.reduce(
          (acc, r) =>
            acc + r.cobros.reduce((a, c) => a + (c.comision_mxn ?? 0), 0),
          0,
        ),
      ),
      // Extensión de horario pagada (1-oct-2026, solo nota como el TUA): la
      // llave SOLO viaja cuando hubo (totales byte-idénticos sin ella).
      ...(extensionPagadaPeriodo !== 0
        ? { extension_pagada_mxn: extensionPagadaPeriodo }
        : {}),
      // COMISIONES A CARGO DEL AVIÓN (6-oct-2026, API 0.0.65): Σ de las filas
      // SOLO si alguna las trae (vuelos en la vigencia); sin ellas, totales
      // byte-idénticos. ganancia_mxn/usd de arriba YA son después de ellas.
      // `comision_vendedor_real_mxn` (0.0.74, invariante 61) junto a las
      // tres de siempre (`comision_vendedor_prov_mxn` suma 0).
      ...(libroConReglaComisiones
        ? {
            comisiones_mxn: sum((r) => r.comisiones_mxn ?? null),
            comision_banco_avion_mxn: sum(
              (r) => r.comision_banco_avion_mxn ?? null,
            ),
            comision_vendedor_prov_mxn: sum(
              (r) => r.comision_vendedor_prov_mxn ?? null,
            ),
            comision_vendedor_real_mxn: sum(
              (r) => r.comision_vendedor_real_mxn ?? null,
            ),
          }
        : {}),
    };

    // ===== Hojas de gastos: clasificación por ORIGEN (regla 28-ago-2026,
    // sustituye a la clasificación solo por categoría) =====
    // OJO (2-sep-2026, pedido del cliente — Ale y Pablo se confundían con
    // dos pestañas): el libro INDIVIDUAL pinta las listas `gastos_indirectos`
    // Y `otros_gastos` JUNTAS en UNA sola pestaña "Gastos Indirectos"
    // (fusión de PRESENTACIÓN en pyservices: filas ordenadas por fecha,
    // totales = suma de los dos totales que ya viajan). El contrato del
    // payload NO cambió: `otros_gastos` sigue viajando aparte porque
    // alimenta la hoja "repartidos a aviones" del Balance general
    // VuelaTour, y la cascada de utilidad resta cada lista UNA vez (restar
    // `otros_usd` además de `gastos_indirectos_usd` cuenta doble). La
    // separación de abajo es, por tanto, de ORIGEN/contrato — no de
    // pestañas del libro individual.
    //  - GAS → hoja "combustible" (query mensual aparte, abajo). Dejarlo en
    //    otra hoja lo contaría DOS veces en la cascada.
    //  - PERMISO → hoja "permisos" (con o sin vuelo).
    //  - Parcial de un REPARTO MANUAL (es_reparto_parcial: FIJO/OTRO/
    //    GASOLINA/VISITA de la empresa repartidos a mano) → lista
    //    `otros_gastos`: administrativos repartidos, la parte de este avión
    //    (filas con la nota "reparto manual: $X de $Y"; el individual las
    //    pinta resaltadas dentro de "Gastos Indirectos", el general en
    //    "repartidos a aviones").
    //    EXCEPCIÓN (29-ago-2026, reclasificación COSMÉTICA): el parcial de
    //    categoría INDIRECTO — y NOMINA (repartible desde el 29-ago) — va a
    //    la lista `gastos_indirectos` — el cliente los busca por su
    //    categoría — conservando su nota "reparto manual: $X de $Y". El
    //    cuadre NO cambia: la cascada suma AMBAS listas, mover la fila mueve
    //    su total de lista y la suma de las dos es idéntica.
    //  - Resto con aeronave_id DIRECTO y SIN vuelo (INDIRECTO, OTRO, FIJO,
    //    REFACCION, OPERACIONES, NOMINA, SERVICIOS, …) → lista
    //    `gastos_indirectos`: gastos que no se pueden ligar a un vuelo pero
    //    sí al avión. EXCEPCIÓN (29-ago-2026): un gasto con
    //    inventario_movimiento_id (REFACCION medio BODEGA de una salida de
    //    inventario) va a la hoja "refacciones" — misma cascada
    //    (indirectos + refacciones == lo de antes; la utilidad no cambia).
    //  - TUAS sin vuelo → FUERA (regla 7: el TUA no resta en ninguna hoja;
    //    se lista en "Otros movimientos" del general y se avisa aquí).
    //  - INDIRECTO ligado a vuelo no debería existir, pero si existe NO se
    //    pierde: cae a indirectos (defensa).
    // La cascada no cambia: suma las 5 listas (combustible, indirectos,
    // refacciones, otros, permisos), cada una UNA vez.
    // Con vuelos COMPARTIDOS en la lista, gastosVuelo trae también gastos del
    // OTRO avión: las hojas solo cargan los de ESTE (herencia por gasto).
    // EXTERNOS: todos los gastos de sus vuelos (misma regla que la fila) —
    // un PERMISO/INDIRECTO de un vuelo ajeno cae a su hoja aquí, no se
    // pierde.
    const avionPorVuelo = new Map(vuelos.map((v) => [v.id, v.aeronave_id]));
    // Misma fuente única que la fila del vuelo (`avionDelGasto`: escala →
    // gasto → vuelo, con herencia) — un PERMISO/INDIRECTO ligado al tramo
    // del otro avión iba al principal con el filtro crudo.
    const gastosVueloDelAvion = modoExternos
      ? gastosVuelo
      : gastosVuelo.filter(
          (g) =>
            avionDelGasto(
              g,
              escalaPorId,
              g.vuelo_id ? (avionPorVuelo.get(g.vuelo_id) ?? null) : null,
            ) === aircraftId,
        );
    // Categorías con destino propio (o sin destino: TUAS) = `HOJAS_APARTE`
    // y parciales que se buscan por su categoría (excepción 29-ago: van a la
    // lista `gastos_indirectos` junto a los directos — espejo en el Libro
    // Dinero, dinero-report.acreditar) = `PARCIAL_A_INDIRECTOS`: los dos
    // viven en `common/hojas-balance.util.ts` (13-oct-2026, invariante 72),
    // compartidos con el espejo `ubicacion-balance-gasto.util`. Desde el
    // 2-sep-2026 el individual pinta ambas listas en la misma pestaña
    // "Gastos Indirectos"; la distinción sigue importando para "repartidos
    // a aviones" del general.
    const filasIndirectosTodas = [
      ...gastosAvion.filter(
        (g) =>
          !HOJAS_APARTE.has(g.categoria) &&
          // LA CATEGORÍA MANDA (11-sep-2026): un OTRO/NOMINA/GASOLINA/FIJO/
          // VISITA sellado a ESTE avión es gasto de la EMPRESA — sale de
          // "Gastos Indirectos" y vive en la hoja "otros gastos" del
          // general. El REPARTO MANUAL sigue ganando: sus clones parciales
          // (`es_reparto_parcial`) SÍ se quedan en el avión que los recibe.
          // Las dos del pago al vendedor tampoco (defensa: siempre traen
          // vuelo, así que no llegan a esta lectura de gastos sin vuelo).
          (g.es_reparto_parcial === true ||
            !CAT_FUERA_DEL_AVION.has(g.categoria)) &&
          (g.es_reparto_parcial !== true ||
            PARCIAL_A_INDIRECTOS.has(g.categoria)),
      ),
      ...gastosVueloDelAvion.filter((g) => g.categoria === 'INDIRECTO'),
    ];
    // Hoja "refacciones" (29-ago): salidas de inventario (gasto ligado a un
    // movimiento de cardex) SALEN de "Gastos Indirectos" a hoja propia. La
    // cascada suma ambas: indirectos + refacciones == lo de antes.
    const filasRefacciones = filasIndirectosTodas.filter(
      (g) => g.inventario_movimiento_id != null,
    );
    const filasIndirectos = filasIndirectosTodas.filter(
      (g) => g.inventario_movimiento_id == null,
    );
    const filasOtros = gastosAvion.filter(
      (g) =>
        g.es_reparto_parcial === true &&
        !PARCIAL_A_INDIRECTOS.has(g.categoria) &&
        !HOJAS_APARTE.has(g.categoria),
    );
    // Permisos: pagos reales de PERMISO del avión, CON o SIN vuelo.
    // AFAC POR VUELO (16-oct-2026, invariante 90; decisión 4 del cliente):
    // los marcados «Pago de AFAC» (fuente única `esPagoAfac`) los paga
    // VuelaTour — SALEN de la hoja «permisos» (⇒ `permisos_usd`, cascada,
    // utilidad cobrada, socios) y viajan aparte en `pagos_afac` (mismas dos
    // fuentes, mismo libro y mes en que vivían sin la marca: marcar no los
    // mueve) para que el general los junte en su resumen AFAC.
    const permisosTodos = [
      ...gastosAvion.filter((g) => g.categoria === 'PERMISO'),
      ...gastosVueloDelAvion.filter((g) => g.categoria === 'PERMISO'),
    ];
    const filasPermisos = permisosTodos.filter((g) => !esPagoAfac(g));
    const folioPorVuelo = new Map(vuelos.map((v) => [v.id, v.folio]));
    const pagosAfac: GastoRow[] = permisosTodos
      .filter((g) => esPagoAfac(g))
      .map((g) => {
        const folio = g.vuelo_id ? folioPorVuelo.get(g.vuelo_id) : undefined;
        return g.vuelo_id
          ? {
              ...g,
              referencia_detalle:
                folio != null ? `vuelo #${String(folio)}` : 'vuelo sin folio',
            }
          : g;
      });
    // TUAS sin vuelo (regla 7): no restan en ninguna hoja — se avisa para
    // que el dinero no parezca perdido (viven en "Otros movimientos").
    const tuasSinVuelo = gastosAvion.filter((g) => g.categoria === 'TUAS');
    if (tuasSinVuelo.length > 0) {
      const porMoneda = new Map<string, number>();
      for (const g of tuasSinVuelo) {
        const m = g.moneda ?? 'MXN';
        porMoneda.set(m, (porMoneda.get(m) ?? 0) + (num(g.monto) ?? 0));
      }
      const montos = [...porMoneda.entries()]
        .map(
          ([m, t]) =>
            `$${round2(t).toLocaleString('es-MX', {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            })} ${m}`,
        )
        .join(' + ');
      pendientes.push(
        `${etiquetaAvion}: ${tuasSinVuelo.length} gasto(s) TUAS sin vuelo por ${montos} — no restan en ninguna hoja (regla 28-ago: el TUA es solo nota); viven en "Otros movimientos" del Balance general (pestaña que lista vuelos de TODOS los estados) — liga cada gasto a su vuelo si lo tiene`,
      );
    }
    // ===== Hoja COMBUSTIBLE (26-ago-2026): el gas del avión en el MES =====
    // (Sus cargas se resuelven aquí, ANTES de construir las hojas: el T.C.
    // de respaldo de un avión sin vuelos, abajo, mira las cinco listas.)
    // Eje fecha_gasto, con o sin vuelo. Litros y $/L viven aquí, ya no por
    // vuelo. El avión de cada carga es el de la FUENTE ÚNICA `avionDelGasto`
    // (verificación 28-ago; misma regla que la fila del vuelo, el reparto a
    // socios y el Libro Dinero): escala del gasto (con herencia) → avión
    // sellado en el gasto → avión del vuelo. Escalas de vuelos del libro:
    // `escalaPorId` (cancelados incluidos); escalas/vuelos FUERA del
    // periodo del libro (vuelo de julio, carga en agosto): el avión crudo
    // embebido en la consulta (misma información, sin otra consulta). Una
    // carga sin vuelo cae al avión sellado, como siempre.
    // EXTERNOS: su consulta ya trae solo el GAS de sus vuelos sin avión.
    const gastosGas: GastoRow[] = modoExternos
      ? gastosGasMes
      : gastosGasMes.filter((g) => {
          const escalaEmb = embebido(g.escala);
          const mapa =
            g.escala_id && !escalaPorId.has(g.escala_id) && escalaEmb
              ? new Map<string, { aeronave_id?: string | null }>([
                  [g.escala_id, escalaEmb],
                ])
              : escalaPorId;
          const vueloAvion = g.vuelo_id
            ? (avionPorVuelo.get(g.vuelo_id) ??
              embebido(g.vuelo)?.aeronave_id ??
              null)
            : null;
          return avionDelGasto(g, mapa, vueloAvion) === aircraftId;
        });

    // ===== T.C. de RESPALDO de las HOJAS de un avión SIN vuelos (revisión
    // 6-oct-2026) =====
    // Sin un solo vuelo en el periodo no hay T.C. de costos (Z): las hojas
    // con pesos salían sin USD y la utilidad, el reparto a socios y —en el
    // general— el bloque «VUELATOUR (empresa)» completo quedaban VACÍOS
    // aunque el dinero fuera un permiso de $2,549 (XB-ANU, oct-2026: 0
    // vuelos, la empresa socia al 30 %). Ahora sus hojas se convierten con
    // el T.C. OFICIAL de referencia del cierre del periodo (su último día,
    // u HOY si aún no termina) por la puerta única `tcOficialDeDias` (mismo
    // memo del general: un día = una consulta), y la utilidad es la pérdida
    // de esos gastos (número, no vacío). Viaja en `totales.tc_promedio` (la
    // celda TC PROMEDIO de las hojas lo muestra) y un pendiente lo dice. Con
    // vuelos NADA cambia, y el T.C. de la FLOTA del general ignora este
    // respaldo (promedia solo libros con vuelos — idéntico al de antes).
    // Sin dato oficial: null, como siempre (el pendiente de abajo lo grita).
    //
    // INGRESOS ASIGNADOS A ESTE AVIÓN (13-oct-2026, API 0.0.75, invariante
    // 67): los de RESULTADO con `aeronave_id` = este avión y `fecha` en el
    // periodo — partición ÚNICA `partirIngresosPorAvion` (el general la pasa
    // ya hecha: una sola lectura de `ingreso`). EXTERNOS no lee ni lleva
    // ingresos. Desde el 0.0.77 (decisión del cliente del 14-oct-2026) YA NO
    // cuentan para este respaldo: cada ingreso se convierte por separado
    // (`usdDeIngresoAvion`: su T.C. propio, el de su gasto ligado o el
    // oficial de SU día), así que un avión con solo ingresos no necesita el
    // oficial del cierre.
    const ingresosAvion: IngresoParaLibro[] =
      aircraftId == null
        ? []
        : ((
            ingresosPartidos ??
            partirIngresosPorAvion(
              await leerIngresosDeResultado(sb, desde, hasta),
            )
          ).porAvion.get(aircraftId) ?? []);
    let tcHojas = tcPromedio;
    if (
      tcPromedio == null &&
      vuelos.length === 0 &&
      [
        filasIndirectos,
        filasRefacciones,
        filasOtros,
        filasPermisos,
        // Un pago de AFAC marcado se convierte IGUAL que sin la marca
        // (invariante 90): el respaldo del T.C. también lo considera.
        pagosAfac,
        gastosGas,
      ].some((l) => l.length > 0)
    ) {
      const hoy = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Cancun',
      }).format(new Date());
      const diaCierre = hasta < hoy ? hasta : hoy;
      const det = (await this.tcOficialDeDias([diaCierre], memoTc)).get(
        diaCierre,
      );
      if (det != null) {
        tcHojas = det.tc;
        totales.tc_promedio = round2(det.tc);
        // Con ingresos asignados (invariante 67; 0.0.77) el texto dice que
        // cada ingreso usó SU T.C. y «resultado»; sin ellos, el de siempre
        // byte a byte.
        pendientes.push(
          ingresosAvion.length > 0
            ? `${etiquetaAvion}: sin vuelos en el periodo — sus hojas de gastos se convirtieron a USD con el T.C. oficial de referencia del ${det.fecha_dato} (${det.tc.toFixed(4)}, ${fuenteTcLegible(det.fuente)}) y cada uno de sus otros ingresos con su T.C. propio o el oficial de su día; la utilidad del periodo es el resultado de esos movimientos`
            : `${etiquetaAvion}: sin vuelos en el periodo — sus hojas de gastos se convirtieron a USD con el T.C. oficial de referencia del ${det.fecha_dato} (${det.tc.toFixed(4)}, ${fuenteTcLegible(det.fuente)}); la utilidad del periodo es la pérdida de esos gastos`,
        );
      }
    }
    // USD INFORMATIVO GASTO POR GASTO de las hojas (decisión del cliente del
    // 19-oct-2026, API 0.0.98, invariante 96): la MISMA conversión que el
    // reparto (`toUsd`): USD tal cual; MXN ÷ (T.C. propio del gasto ?? T.C.
    // oficial de SU día ?? T.C. de las hojas, el respaldo de siempre). Sin
    // redondear por gasto (round2 al final de la hoja). Los PESOS no cambian.
    // Sin T.C. de las hojas (un vuelo sin ningún T.C. en el libro) las hojas
    // siguen SIN dólares, como siempre: jamás una utilidad que omite la venta.
    const usdDeGastoHoja = (g: GastoRow): number | null => {
      if (tcHojas == null) return null;
      const monto = num(g.monto) ?? 0;
      if (g.moneda !== 'MXN') return monto;
      const conv = tcUsdDeGastoMxn(g, tcHojas, 'T.C. promedio de las hojas');
      return conv ? monto / conv.tc : null;
    };
    // PESOS DE UN GASTO EN DÓLARES SIN `tc_gasto` (20-oct-2026, invariante
    // 99): el T.C. oficial de SU día —la MISMA regla del reparto (`toMxn`:
    // USD × tc_gasto ?? oficial del día)— antes del respaldo de siempre (el
    // T.C. promedio de las hojas). Así la hoja «Gastos Indirectos» del
    // balance y el grupo INDIRECTO del reparto dicen los MISMOS pesos.
    const tcMxnDeGastoUsd = (
      g: GastoRow,
    ): { tc: number; lugar: string } | null => {
      const dia = diaGasto(g);
      const det = dia ? oficialPorDiaGasto.get(dia) : undefined;
      return det != null
        ? { tc: det.tc, lugar: `T.C. oficial del ${det.fecha_dato}` }
        : null;
    };
    // Nombre de PESTAÑA con el que los pendientes citan la hoja (2-sep-2026):
    // el libro individual pinta `gastos_indirectos` y `otros_gastos` en UNA
    // sola pestaña "Gastos Indirectos" (antes 'gastos indirectos de avión' y
    // 'otros gastos'). En el general las filas de `otros_gastos` viven en
    // "repartidos a aviones"; el prefijo "Avión X:" del pendiente ubica.
    const hojaIndirectos = this.buildHoja(
      filasIndirectos,
      tcHojas,
      horasVoladas,
      'Gastos Indirectos',
      pendientes,
      { usdDeGasto: usdDeGastoHoja, tcMxnDeGasto: tcMxnDeGastoUsd },
    );
    // Hoja "refacciones": mismo ledger + el id del movimiento de cardex y
    // el `tc_gasto` de SU gasto por fila (mismo orden estable por fecha que
    // buildHoja — patrón de los litros de combustible): el GENERAL convierte
    // el costo de la salida con el MISMO T.C. con que la fila convirtió la
    // venta (25-sep-2026).
    const hojaRefaccionesBase = this.buildHoja(
      filasRefacciones,
      tcHojas,
      horasVoladas,
      'refacciones',
      pendientes,
      { usdDeGasto: usdDeGastoHoja, tcMxnDeGasto: tcMxnDeGastoUsd },
    );
    const hojaRefacciones = {
      ...hojaRefaccionesBase,
      filas: adjuntarLigasRefacciones(
        hojaRefaccionesBase.filas,
        filasRefacciones,
      ),
    };
    // Misma pestaña que `gastos_indirectos` en el individual (2-sep-2026);
    // la lista viaja aparte para "repartidos a aviones" del general.
    const hojaOtros = this.buildHoja(
      filasOtros,
      tcHojas,
      horasVoladas,
      'Gastos Indirectos',
      pendientes,
      { usdDeGasto: usdDeGastoHoja, tcMxnDeGasto: tcMxnDeGastoUsd },
    );
    // T.C. por fila + MONTO MXN como fórmula en la hoja 'permisos'
    // (13-oct-2026, invariante 59): SOLO esta hoja lleva `tc_aplicado` por
    // fila y la bandera `tc_por_fila`; las demás siguen byte-idénticas.
    const hojaPermisos = this.buildHoja(
      filasPermisos,
      tcHojas,
      horasVoladas,
      'permisos',
      pendientes,
      {
        tcPorFila: true,
        usdDeGasto: usdDeGastoHoja,
        tcMxnDeGasto: tcMxnDeGastoUsd,
      },
    );
    // Pagos de AFAC marcados (invariante 90): MISMA conversión que la hoja
    // «permisos» (tc_gasto ?? T.C. de las hojas); NO entran a la cascada.
    const hojaPagosAfac =
      pagosAfac.length > 0
        ? this.buildHoja(
            pagosAfac,
            tcHojas,
            horasVoladas,
            'pagos AFAC',
            pendientes,
            {
              tcPorFila: true,
              usdDeGasto: usdDeGastoHoja,
              tcMxnDeGasto: tcMxnDeGastoUsd,
            },
          )
        : null;
    const hojaCombustibleBase = this.buildHoja(
      gastosGas,
      tcHojas,
      horasVoladas,
      'combustible',
      pendientes,
      { usdDeGasto: usdDeGastoHoja, tcMxnDeGasto: tcMxnDeGastoUsd },
    );
    const litrosPorFila = [...gastosGas]
      .sort((a, b) => (a.fecha_gasto ?? '').localeCompare(b.fecha_gasto ?? ''))
      .map((g) => pos(g.litros));
    let litrosAcum = 0;
    for (const l of litrosPorFila) litrosAcum += l ?? 0;
    const litrosTotal = round2(litrosAcum);
    const hojaCombustible = {
      ...hojaCombustibleBase,
      filas: hojaCombustibleBase.filas.map((f, i) => ({
        ...f,
        litros: litrosPorFila[i] ?? null,
      })),
      litros_total: litrosTotal,
      precio_litro_prom:
        litrosTotal > 0 && hojaCombustibleBase.total_mxn > 0
          ? round2(hojaCombustibleBase.total_mxn / litrosTotal)
          : null,
    };
    // Hoja «Otros ingresos» (13-oct-2026, API 0.0.75, invariante 67): los
    // ingresos asignados a este avión, netos de comisión. Su TOTAL USD SUMA
    // en la cascada. CONVERSIÓN ÚNICA (decisión del cliente del 14-oct-2026,
    // API 0.0.77): cada ingreso con `usdDeIngresoAvion` —la MISMA del reparto
    // y del tablero— (ING-4 = 2,746.70 en los tres; antes ÷ `tcHojas` daba
    // 2,710.47). El oficial de su día sale de la puerta única
    // `tcOficialDeDias` (memo por día compartido con el general). REEMBOLSO
    // LIGADO (revisión F3): un REEMBOLSO_DEVOLUCION en pesos cuyo gasto en
    // pesos le CARGA este libro al avión se convierte con el divisor con que
    // el libro convierte ese gasto, armado de lo que el libro YA calculó
    // (cero consultas) por la fuente única `gastosLigadosDelLibro`: las
    // partes que RESTAN en la utilidad —los 'suma' de los vínculos de cada
    // fila de vuelo CON ganancia (`tc_costos ?? tcPromedio`, el divisor de
    // `ganancia_usd`; una fila sin parte en la venta no resta sus gastos) y
    // las filas de sus hojas ledger (`tcHojas`)— con su MONTO cargado
    // (revisión del 14-oct-2026: la TUA o la extensión trasladadas, el resto
    // de un reparto manual o una fila con factor 0 NO son del avión). Hasta
    // lo cargado, reembolso y gasto se anulan; lo demás lo avisa la hoja.
    const gastoDeVueloPorId = new Map<string, GastoRow>();
    for (const lista of gastosPorVuelo.values()) {
      for (const g of lista) if (g.id) gastoDeVueloPorId.set(g.id, g);
    }
    // Desde el 0.0.98 (invariante 96) el divisor de cada gasto es el MISMO
    // con el que el libro lo convierte a USD: T.C. propio ?? oficial de SU
    // día ?? el respaldo de siempre (T.C. de costos del vuelo o de las
    // hojas). Así un reembolso ligado se sigue anulando exacto.
    const partesCargadas: ParteGastoCargada[] = [];
    for (const fila of filasVuelo) {
      if (fila.ganancia_usd == null) continue;
      const respaldo = fila.tc_costos ?? tcPromedio;
      const lugarRespaldo =
        fila.tc_costos != null
          ? `T.C. de costos del vuelo #${fila.folio}`
          : 'T.C. promedio de las hojas';
      for (const vinc of [
        ...(fila.op_vinculos ?? []),
        ...(fila.piloto_vinculos ?? []),
        ...(fila.otros_vinculos ?? []),
      ]) {
        if (vinc.rol !== 'suma' || vinc.monto_mxn == null) continue;
        const g = gastoDeVueloPorId.get(vinc.id);
        if (!g || g.moneda !== 'MXN') continue;
        const conv = tcUsdDeGastoMxn(g, respaldo, lugarRespaldo);
        if (!conv || !(conv.tc > 0)) continue;
        partesCargadas.push({
          gasto_id: vinc.id,
          tc: conv.tc,
          mxn: vinc.monto_mxn,
          fecha: diaGasto(g),
          lugar: conv.lugar,
        });
      }
    }
    for (const g of [
      ...filasIndirectos,
      ...filasRefacciones,
      ...filasOtros,
      ...filasPermisos,
      ...gastosGas,
    ]) {
      if (!g.id || g.moneda !== 'MXN') continue;
      const conv = tcUsdDeGastoMxn(g, tcHojas, 'T.C. promedio de las hojas');
      if (!conv || !(conv.tc > 0)) continue;
      partesCargadas.push({
        gasto_id: g.id,
        tc: conv.tc,
        mxn: round2(num(g.monto) ?? 0),
        fecha: diaGasto(g),
        lugar: conv.lugar,
      });
    }
    const divisorDeGastoMxn = gastosLigadosDelLibro(partesCargadas);
    const oficialIngresos = await this.tcOficialDeDias(
      ingresosAvion
        .map(diaTcOficialIngreso)
        .filter((d): d is string => d != null),
      memoTc,
    );
    const conversiones = new Map<string, ConversionIngreso>();
    for (const i of ingresosAvion) {
      const dia = diaTcOficialIngreso(i);
      conversiones.set(
        i.id,
        usdDeIngresoAvion(i, {
          oficialDelDia: dia ? (oficialIngresos.get(dia) ?? null) : null,
          gastoLigado: i.gasto_id
            ? (divisorDeGastoMxn.get(i.gasto_id) ?? null)
            : null,
        }),
      );
    }
    const hojaOtrosIngresos = hojaOtrosIngresosAvion(
      ingresosAvion,
      conversiones,
      pendientes,
      divisorDeGastoMxn,
    );
    // Vigilancia MENSUAL del combustible (sustituye a los regaños por vuelo):
    // un avión que voló sin una sola carga en el mes es captura faltante.
    if (horasVoladas > 0 && gastosGas.length === 0) {
      pendientes.push(
        `${etiquetaAvion}: voló ${horasVoladas.toFixed(
          1,
        )} hr en el periodo y no hay NINGUNA carga de combustible capturada`,
      );
    }
    const gasSinLitrosMes = gastosGas.filter(
      (g) => pos(g.litros) == null,
    ).length;
    if (gasSinLitrosMes > 0) {
      pendientes.push(
        `${etiquetaAvion}: ${gasSinLitrosMes} carga(s) de combustible sin litros — el $/litro del mes queda incompleto`,
      );
    }
    // $/L fuera de banda (verificación 26-ago: XB-PEV a $103.50/L, ~3× el
    // mercado — litros o monto mal capturados): banda generosa 10–80 MXN/L.
    for (let i = 0; i < hojaCombustible.filas.length; i++) {
      const fila = hojaCombustible.filas[i];
      const litros = fila.litros;
      if (fila.monto_mxn == null || litros == null || litros <= 0) continue;
      const precio = fila.monto_mxn / litros;
      if (precio > 80 || precio < 10) {
        pendientes.push(
          `${etiquetaAvion}: carga de combustible del ${
            fila.fecha ?? 'sin fecha'
          } con $/litro inusual ($${round2(precio).toLocaleString(
            'es-MX',
          )}/L) — revisar litros y monto en Combustibles`,
        );
      }
    }

    // ===== RESERVA DE OVERHAUL DEL PERIODO (19-oct-2026, API 0.0.98,
    // invariante 96): lo que el avión APORTA para el overhaul de sus motores
    // en el periodo, con la MISMA aritmética del reparto (fuente única
    // `common/reserva-overhaul.util`). En pesos, al T.C. oficial del cierre
    // (día min(hasta, hoy Cancún)), el mismo del reparto. EXTERNOS no la
    // lleva. LA RESERVA RESTA EN LA CASCADA, ANTES DEL TOTAL (9-nov-2026,
    // API 0.0.129, invariante 125; pedido del cliente: «que quede antes del
    // total», como en su Excel manual y en el Diseño Funcional §4.8):
    // UTILIDAD DESPUÉS DE GASTOS y UTILIDAD COBRADA ya la descuentan y los
    // socios reciben su % de la cobrada; `reserva_overhaul_en_cascada` es el
    // DISCRIMINADOR para pyservices (fila «(−) RESERVA DE OVERHAUL» después
    // de «(−) PERMISOS»). Historia: del 19-oct al 6-nov fue solo informativa
    // (invariante 96); del 7 al 9-nov restó DESPUÉS de la utilidad cobrada
    // (`utilidad_a_repartir_*`, invariante 124, retirada).
    let reservaBalance: {
      reserva_overhaul_usd: number;
      reserva_overhaul_mxn: number | null;
      reserva_overhaul_horas_hr: number;
      reserva_overhaul_usd_hr: number;
      reserva_overhaul_motores: number;
      reserva_overhaul_tc: number | null;
      reserva_overhaul_tc_dia: string | null;
      reserva_overhaul_incompleta: boolean;
      reserva_overhaul_en_cascada: true;
      /**
       * ADITIVOS (10-nov-2026, API 0.0.135, invariante 130; solo con
       * tarifas con vigencia): las horas partidas por tarifa («a partir
       * de»), las voladas ANTES de la primera (sin reserva) y el día en que
       * esa primera empieza.
       */
      reserva_overhaul_tramos?: TramoReservaOverhaul[];
      reserva_overhaul_horas_sin_tarifa_hr?: number;
      reserva_overhaul_primera_vigencia?: string | null;
    } | null = null;
    if (!modoExternos && aircraftId) {
      // Las horas de cada fila por la tarifa vigente el DÍA del vuelo; con
      // una sola tarifa para todo el periodo es la cuenta de siempre.
      const horasPorDia = new Map<string, number>();
      for (const r of filasVuelo) {
        const h = r.tiempo_vuelo;
        if (h == null || !(h > 0)) continue;
        const dia = r.fecha ?? hasta;
        horasPorDia.set(dia, (horasPorDia.get(dia) ?? 0) + h);
      }
      const reservaPeriodo = reservaOverhaulDelPeriodo({
        tarifas: tarifasReserva,
        aeronaveId: aircraftId,
        horasPorDia,
        horasTotal: horasVoladas,
        hasta,
      });
      const tarifa = {
        usd_por_hora: reservaPeriodo.usd_por_hora,
        motores: reservaPeriodo.motores,
      };
      const reservaUsd = reservaPeriodo.usd;
      const reservaConVigencia = reservaPeriodo.con_vigencia;
      const hoyReserva = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Cancun',
      }).format(new Date());
      const diaReserva = hasta < hoyReserva ? hasta : hoyReserva;
      const detReserva =
        reservaUsd === 0
          ? null
          : ((await this.tcOficialDeDias([diaReserva], memoTc)).get(
              diaReserva,
            ) ?? null);
      reservaBalance = {
        reserva_overhaul_usd: reservaUsd,
        reserva_overhaul_mxn:
          reservaUsd === 0
            ? 0
            : detReserva
              ? round2(reservaUsd * detReserva.tc)
              : null,
        reserva_overhaul_horas_hr: round2(horasVoladas),
        reserva_overhaul_usd_hr: tarifa.usd_por_hora,
        reserva_overhaul_motores: tarifa.motores,
        reserva_overhaul_tc: detReserva?.tc ?? null,
        reserva_overhaul_tc_dia: detReserva?.fecha_dato ?? null,
        reserva_overhaul_incompleta: reservaPeriodo.incompleta,
        reserva_overhaul_en_cascada: true,
        ...(reservaConVigencia
          ? {
              reserva_overhaul_tramos: reservaPeriodo.tramos,
              reserva_overhaul_horas_sin_tarifa_hr:
                reservaPeriodo.horas_sin_tarifa_hr,
              reserva_overhaul_primera_vigencia:
                reservaPeriodo.primera_vigencia,
            }
          : {}),
      };
    }
    // Lo que resta la cascada (0 sin reserva y en EXTERNOS). En pesos, null
    // sin T.C. oficial: la cascada en pesos se propaga en null desde UTILIDAD
    // DESPUÉS DE GASTOS, como con cualquier hoja sin pesos.
    const reservaCascadaUsd = reservaBalance?.reserva_overhaul_usd ?? 0;
    const reservaCascadaMxn: number | null = reservaBalance
      ? reservaBalance.reserva_overhaul_mxn
      : 0;

    // ===== Balance (todo USD; null se propaga si falta TC) =====
    // Refacciones (29-ago) restan como hoja propia: indirectos + refacciones
    // == los indirectos de antes — la utilidad NO cambia.
    // «(+) OTROS INGRESOS USD» (13-oct-2026, API 0.0.75, invariante 67): los
    // ingresos asignados a este avión SUMAN (0 sin ingresos: la cascada de
    // siempre); su null también se propaga.
    const utilidadAntes = totales.ganancia_usd;
    const hojasUsd = [
      hojaCombustible.usd,
      hojaIndirectos.usd,
      hojaRefacciones.usd,
      hojaOtros.usd,
      hojaPermisos.usd,
      hojaOtrosIngresos.usd,
    ];
    const utilidadDespues = hojasUsd.every((u) => u != null)
      ? round2(
          utilidadAntes -
            (hojaCombustible.usd ?? 0) -
            (hojaIndirectos.usd ?? 0) -
            (hojaRefacciones.usd ?? 0) -
            (hojaOtros.usd ?? 0) -
            (hojaPermisos.usd ?? 0) -
            reservaCascadaUsd +
            (hojaOtrosIngresos.usd ?? 0),
        )
      : null;
    const porCobrarUsdTotal = totales.por_cobrar_usd;
    const utilidadCobrada =
      utilidadDespues != null
        ? round2(utilidadDespues - porCobrarUsdTotal)
        : null;

    // ===== Balance EN PESOS (18-oct-2026, API 0.0.94, invariante 92) =====
    // Pedido del cliente: «en los balances debe venir todo en pesos porque
    // casi siempre se les transfiere a los socios en pesos». PESOS REALES:
    // la MISMA cascada con lo que el libro YA tiene en pesos (GANANCIA MXN
    // de las filas —venta del avión al T.C. de la cotización menos sus
    // costos en pesos—, el TOTAL MXN de cada hoja y el POR COBRAR MXN), sin
    // convertir el resultado USD con un T.C. único. Nada se recalcula: cada
    // término es una celda que el libro ya pinta. null se propaga igual que
    // en USD (una hoja con una fila sin pesos deja la cascada vacía).
    const mxnDeHoja = (h: {
      filas: ReadonlyArray<{ monto_mxn: number | null }>;
      total_mxn: number;
    }): number | null =>
      h.filas.some((f) => f.monto_mxn == null) ? null : round2(h.total_mxn);
    const utilidadAntesMxn = totales.ganancia_mxn;
    const combustibleMxn = mxnDeHoja(hojaCombustible);
    const indirectosMxn = mxnDeHoja(hojaIndirectos);
    const refaccionesMxn = mxnDeHoja(hojaRefacciones);
    const otrosMxn = mxnDeHoja(hojaOtros);
    const permisosMxn = mxnDeHoja(hojaPermisos);
    const otrosIngresosAvionMxn = hojaOtrosIngresos.filas.some(
      (f) => f.neto_mxn == null,
    )
      ? null
      : round2(hojaOtrosIngresos.total_mxn);
    const utilidadDespuesMxn =
      combustibleMxn != null &&
      indirectosMxn != null &&
      refaccionesMxn != null &&
      otrosMxn != null &&
      permisosMxn != null &&
      reservaCascadaMxn != null &&
      otrosIngresosAvionMxn != null
        ? round2(
            utilidadAntesMxn -
              combustibleMxn -
              indirectosMxn -
              refaccionesMxn -
              otrosMxn -
              permisosMxn -
              reservaCascadaMxn +
              otrosIngresosAvionMxn,
          )
        : null;
    const porCobrarMxnTotal = totales.por_cobrar_mxn;
    const utilidadCobradaMxn =
      utilidadDespuesMxn != null
        ? round2(utilidadDespuesMxn - porCobrarMxnTotal)
        : null;
    // Σ de las COMISIONES en pesos que restaron las filas (solo las que
    // tienen GANANCIA MXN: sin ella la fila no restó nada). Mismo criterio
    // que `comisionesUsdPeriodo` en USD; las sombras ya no las traen.
    const comisionesMxnPeriodo = round2(
      filasVuelo.reduce(
        (acc, r) =>
          r.ganancia_mxn != null && r.comisiones_mxn != null
            ? acc + r.comisiones_mxn
            : acc,
        0,
      ),
    );

    // Socios vigentes en el periodo (mismo criterio de vigencia que el módulo
    // de reparto) con nombre real desde usuario. `sociosVigentes` queda
    // alineado por índice con `socios` (invariante 100: las entregas se
    // casan por `socio_id` sin meter el id al payload).
    const sociosVigentes = sociosAll
      .filter(
        (s) =>
          s.vigente_desde <= hasta &&
          (s.vigente_hasta === null || s.vigente_hasta >= desde),
      )
      .sort((a, b) => Number(b.porcentaje) - Number(a.porcentaje));
    const socios = sociosVigentes.map((s) => {
      const u = Array.isArray(s.usuario) ? s.usuario[0] : s.usuario;
      const pct = Number(s.porcentaje);
      return {
        nombre: u?.nombre ?? 'Socio',
        porcentaje: pct,
        // Provisional: abajo (`sociosConReserva`) queda como utilidad antes
        // de la reserva − su parte de la reserva (API 0.0.130).
        monto_usd:
          utilidadCobrada != null
            ? round2((pct / 100) * utilidadCobrada)
            : null,
        // ADITIVO (6-oct-2026, API 0.0.59): la empresa como socia. El
        // bloque «VUELATOUR (empresa)» del general suma ESTE monto.
        es_empresa: u?.es_empresa === true,
        // ADITIVO (18-oct-2026, API 0.0.94, invariante 92): lo que le toca
        // EN PESOS de la utilidad cobrada en pesos (lo que se transfiere).
        monto_mxn:
          utilidadCobradaMxn != null
            ? round2((pct / 100) * utilidadCobradaMxn)
            : null,
        // RESERVA POR SOCIO (20-oct-2026, invariante 99; a TODOS desde el
        // 6-nov-2026, invariante 121): se completa abajo, cuando ya se
        // conoce la reserva del periodo.
        descuenta_reserva: descuentaReservaSocio(s),
      };
    });

    // ===== Pendientes a nivel avión (los de ficha/socios/servicio no
    // aplican al libro EXTERNOS: no es un avión) =====
    if (!modoExternos && hojaIndirectos.filas.length === 0) {
      pendientes.push(
        `${etiquetaAvion}: sin gastos del avión sin vuelo (indirectos, hoja "Gastos Indirectos") en el periodo — verificar que no falte captura`,
      );
    }
    if (!modoExternos && permisoAfacUsdHr == null) {
      pendientes.push(
        `${etiquetaAvion}: provisión permiso AFAC no configurada (campo "Aportación AFAC USD/hr" en la ficha del avión) — columna PERMISO AFAC vacía`,
      );
    }
    if (tcOficialPorVuelo.size > 0) {
      const fuentes = [
        ...new Set(
          [...tcOficialPorVuelo.values()].map((d) => fuenteTcLegible(d.fuente)),
        ),
      ].join(' / ');
      pendientes.push(
        `${etiquetaAvion}: ${tcOficialPorVuelo.size} vuelo(s) sin tipo de cambio en la cotización — se usó el TC oficial de referencia (open.er-api / BCE) del día de la cotización (fuente: ${fuentes}); celdas marcadas en azul claro en la hoja maestra`,
      );
    }
    if (tcPromedio == null && vuelos.length > 0) {
      pendientes.push(
        `${etiquetaAvion}: sin TC de costos en ningún vuelo del periodo — indicadores USD vacíos`,
      );
    }
    if (modoExternos) {
      // EXTERNOS no tiene socios ni bloque de reparto: nada que avisar.
    } else if (socios.length === 0) {
      pendientes.push(
        `${etiquetaAvion}: sin socios vigentes configurados — el balance no reparte la utilidad`,
      );
    } else {
      pendientes.push(
        `Socios: porcentajes registrados ${socios
          .map((s) => `${s.nombre} ${s.porcentaje}%`)
          .join(' / ')} — verificar contra el reparto real del avión`,
      );
    }
    if (utilidadDespues == null) {
      pendientes.push(
        `${etiquetaAvion}: hojas de gastos sin TC promedio — la utilidad después de gastos queda vacía`,
      );
    }
    if (vuelos.length === 0) {
      pendientes.push(
        `${etiquetaAvion}: sin vuelos en el periodo ${desde} a ${hasta}`,
      );
    }
    // Servicio por horas (pedido del mecánico, 18-ago-2026): la hoja de
    // pendientes también avisa el PRÓXIMO servicio del programa — mismo
    // cálculo que la ficha del avión y la alerta push (proximoServicio,
    // cada intervalo cuenta desde la base y manda el más cercano). El
    // tacómetro usado es el último del PERIODO: el libro es el cierre del
    // mes y así se lee (con el mes corriente = el hobbs actual).
    const intervalosServicio = (
      (avion.servicio_intervalos as unknown[]) ?? []
    ).map(Number);
    let maxTacoPeriodo = 0;
    for (const e of escalas) {
      // Tramos cancelados fuera (como siempre: la consulta ahora los trae).
      if (e.cancelada_at != null) continue;
      if (
        (e.aeronave_id ?? avionPorVuelo.get(e.vuelo_id) ?? null) !== aircraftId
      )
        continue;
      for (const t of [num(e.taco_salida), num(e.taco_llegada)])
        if (t != null && t > maxTacoPeriodo) maxTacoPeriodo = t;
    }
    // RESERVA DE OVERHAUL POR SOCIO (20-oct-2026, invariante 99): la MISMA
    // regla del reparto a socios. Desde el 9-nov-2026 (invariante 125) la
    // reserva ya restó EN la cascada; para que cada socio VEA lo que se le
    // descuenta (pedido del cliente del mismo día, API 0.0.130: «que sea
    // claro en cada total lo que se les está descontando»), la tabla de
    // socios lleva tres cifras por renglón: `utilidad_*` = su % de la
    // utilidad cobrada ANTES de la reserva (cobrada + reserva), `reserva_*`
    // = su % de la reserva y `monto_*` = utilidad − reserva, EXACTO por
    // renglón (es la fórmula de la celda de pyservices; Σ montos puede
    // diferir un centavo de la cobrada, como en el reparto). Sin reserva
    // (EXTERNOS, 0 horas): reserva 0 y monto = utilidad = su % de la cobrada.
    const cobradaAntesReservaUsd =
      utilidadCobrada == null
        ? null
        : round2(utilidadCobrada + reservaCascadaUsd);
    const cobradaAntesReservaMxn =
      utilidadCobradaMxn == null || reservaCascadaMxn == null
        ? null
        : round2(utilidadCobradaMxn + reservaCascadaMxn);
    const sociosConReserva = socios.map((s) => {
      const pct = s.porcentaje;
      const reservaUsd = reservaBalance
        ? round2((pct / 100) * reservaBalance.reserva_overhaul_usd)
        : 0;
      const reservaMxn = reservaBalance
        ? reservaBalance.reserva_overhaul_mxn == null
          ? null
          : round2((pct / 100) * reservaBalance.reserva_overhaul_mxn)
        : 0;
      const utilidadUsd =
        cobradaAntesReservaUsd == null
          ? null
          : round2((pct / 100) * cobradaAntesReservaUsd);
      const utilidadMxn =
        cobradaAntesReservaMxn == null
          ? null
          : round2((pct / 100) * cobradaAntesReservaMxn);
      return {
        ...s,
        monto_usd:
          utilidadUsd == null ? null : round2(utilidadUsd - reservaUsd),
        monto_mxn:
          utilidadMxn == null || reservaMxn == null
            ? null
            : round2(utilidadMxn - reservaMxn),
        utilidad_usd: utilidadUsd,
        utilidad_mxn: utilidadMxn,
        reserva_usd: reservaUsd,
        reserva_mxn: reservaMxn,
      };
    });
    // ENTREGAS A SOCIOS (21-oct-2026, invariante 100). Pedido del cliente:
    // «agregar en el balance general y por avión los pagos que se vayan
    // dando a los socios». Por socio, ADITIVO: lo YA entregado «por este
    // avión» en los meses del periodo (`entregasPorSocioDelAvion`: la MISMA
    // regla de la pantalla por avión del reparto) EN PESOS con el USD
    // informativo y el conteo, y lo que FALTA (`monto_mxn` − entregado; null
    // sin pesos; NEGATIVO = se le adelantó). Por avión, las Σ. Un socio con
    // entregas que ya no está vigente entra como renglón con porcentaje 0 y
    // montos 0: ese dinero no desaparece del libro. Dos vigencias del mismo
    // socio: sus entregas van en la primera (la de mayor %); la otra, 0.
    // Sin la cuenta corriente (`entregasPeriodo` null) NADA de esto viaja:
    // el bloque y los socios quedan como hasta el 0.0.101. EXTERNOS no
    // tiene socios: tampoco.
    const entregasPeriodo =
      modoExternos || aircraftId == null
        ? null
        : entregasSocios === undefined
          ? await this.entregasSociosVivas()
          : entregasSocios;
    let sociosPayload: BalanceAvionSocioPayload[] = sociosConReserva;
    let entregasAvion: {
      entregado_socios_mxn: number;
      por_entregar_socios_mxn: number | null;
      vuelos_utilidades_socios_mxn?: number;
      entregado_efectivo_socios_mxn?: number;
      vuelos_utilidades?: BalanceVueloUtilidadesPayload[];
    } | null = null;
    if (entregasPeriodo != null && aircraftId != null) {
      const porSocio = entregasPorSocioDelAvion(
        entregasPeriodo,
        aircraftId,
        desde,
        hasta,
      );
      // VUELOS PAGADOS CON UTILIDADES (23-nov-2026, invariante 143): de lo
      // entregado, lo que fue un vuelo que el socio pagó con sus utilidades.
      // Solo se pregunta por las entregas `OTRO` de ESTE avión y periodo
      // (toda entrega de vuelo lo es): sin ellas, ni una consulta ni una
      // llave nueva — el libro sale como hasta el 0.0.147.
      const candidatasVuelo = entregasQueCuentanEnAvion(
        entregasPeriodo,
        aircraftId,
        desde,
        hasta,
      ).filter((r) => r.metodo === METODO_COBRO_UTILIDADES);
      const vuelosAvion = vuelosUtilidadesDelAvion(
        entregasPeriodo,
        aircraftId,
        desde,
        hasta,
        candidatasVuelo.length > 0
          ? await vuelosDeEntregas(
              this.supabase.service,
              candidatasVuelo.map((r) => r.id),
            )
          : new Map<string, VueloDeEntrega>(),
      );
      const hayVuelos = vuelosAvion.detalle.length > 0;
      const llavesVuelos = (
        e: EntregasDeSocio | undefined,
        vu: EntregasDeSocio | undefined,
      ) =>
        hayVuelos
          ? {
              vuelos_utilidades_mxn: vu?.mxn ?? 0,
              entregado_efectivo_mxn: round2((e?.mxn ?? 0) - (vu?.mxn ?? 0)),
              entregado_efectivo_usd: round2((e?.usd ?? 0) - (vu?.usd ?? 0)),
            }
          : {};
      const nombreDeSocio = new Map<string, string>();
      const vistos = new Set<string>();
      const conEntregas: BalanceAvionSocioPayload[] = sociosConReserva.map(
        (s, i) => {
          const id = sociosVigentes[i].socio_id;
          const primera = !vistos.has(id);
          const e = primera ? porSocio.get(id) : undefined;
          const vu = primera ? vuelosAvion.porSocio.get(id) : undefined;
          vistos.add(id);
          if (primera) nombreDeSocio.set(id, s.nombre);
          const entregadoMxn = e?.mxn ?? 0;
          return {
            ...s,
            entregado_mxn: entregadoMxn,
            entregado_usd: e?.usd ?? 0,
            entregas: e?.n ?? 0,
            por_entregar_mxn:
              s.monto_mxn == null ? null : round2(s.monto_mxn - entregadoMxn),
            ...llavesVuelos(e, vu),
          };
        },
      );
      const fuera = [...porSocio.keys()].filter((id) => !vistos.has(id));
      if (fuera.length > 0) {
        const identidad = await this.identidadSociosFuera(fuera, sociosAll);
        const nombreDe = (id: string) => identidad.get(id)?.nombre ?? 'Socio';
        // Orden estable para el libro: por nombre (es-MX) y luego por id.
        fuera.sort(
          (a, b) =>
            nombreDe(a).localeCompare(nombreDe(b), 'es-MX') ||
            a.localeCompare(b),
        );
        for (const id of fuera) {
          const e = porSocio.get(id)!;
          const u = identidad.get(id);
          conEntregas.push({
            nombre: nombreDe(id),
            porcentaje: 0,
            monto_usd: 0,
            es_empresa: u?.es_empresa === true,
            monto_mxn: 0,
            descuenta_reserva: false,
            utilidad_usd: 0,
            utilidad_mxn: 0,
            reserva_usd: 0,
            reserva_mxn: 0,
            entregado_mxn: e.mxn,
            entregado_usd: e.usd,
            entregas: e.n,
            por_entregar_mxn: round2(0 - e.mxn),
            ...llavesVuelos(e, vuelosAvion.porSocio.get(id)),
          });
          nombreDeSocio.set(id, nombreDe(id));
        }
      }
      sociosPayload = conEntregas;
      entregasAvion = {
        entregado_socios_mxn: round2(
          conEntregas.reduce((acc, s) => acc + (s.entregado_mxn ?? 0), 0),
        ),
        por_entregar_socios_mxn: conEntregas.some(
          (s) => s.por_entregar_mxn == null,
        )
          ? null
          : round2(
              conEntregas.reduce(
                (acc, s) => acc + (s.por_entregar_mxn ?? 0),
                0,
              ),
            ),
        ...(hayVuelos
          ? {
              vuelos_utilidades_socios_mxn: round2(
                conEntregas.reduce(
                  (acc, s) => acc + (s.vuelos_utilidades_mxn ?? 0),
                  0,
                ),
              ),
              entregado_efectivo_socios_mxn: round2(
                conEntregas.reduce(
                  (acc, s) => acc + (s.entregado_efectivo_mxn ?? 0),
                  0,
                ),
              ),
              vuelos_utilidades: vuelosAvion.detalle.map((d) => ({
                folio: d.folio,
                fecha: d.fecha,
                socio: nombreDeSocio.get(d.socio_id) ?? 'Socio',
                matricula: d.matricula,
                cliente: d.cliente,
                monto_mxn: d.monto_mxn,
              })),
            }
          : {}),
      };
    }
    if (modoExternos) {
      // Sin avión de flota: sin programa de servicio que vigilar.
    } else if (intervalosServicio.filter((n) => n > 0).length === 0) {
      pendientes.push(
        `${etiquetaAvion}: sin programa de servicio por horas configurado (ficha del avión → Programa de servicio)`,
      );
    } else if (maxTacoPeriodo > 0) {
      const prox = this.aircraft.proximoServicio(
        intervalosServicio,
        Number(avion.servicio_horas_base ?? 0),
        maxTacoPeriodo,
      );
      if (prox) {
        pendientes.push(
          `${etiquetaAvion}: próximo servicio de ${prox.intervalo} h a las ${prox.a_las} — faltan ${prox.faltan} h (último tacómetro del periodo: ${maxTacoPeriodo.toFixed(1)})`,
        );
      }
    }

    return {
      generado: new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Cancun',
      }).format(new Date()),
      matricula,
      modelo: avion.modelo,
      periodo_desde: desde,
      periodo_hasta: hasta,
      permiso_afac_usd_hr: permisoAfacUsdHr,
      tc_promedio: totales.tc_promedio,
      horas_voladas_hr: horasVoladas,
      vuelos: filasVuelo,
      totales,
      gastos_indirectos: hojaIndirectos,
      refacciones: hojaRefacciones,
      otros_gastos: hojaOtros,
      permisos: hojaPermisos,
      combustible: hojaCombustible,
      balance: {
        utilidad_antes_usd: utilidadAntes,
        combustible_usd: hojaCombustible.usd,
        gastos_indirectos_usd: hojaIndirectos.usd,
        refacciones_usd: hojaRefacciones.usd,
        otros_usd: hojaOtros.usd,
        permisos_usd: hojaPermisos.usd,
        utilidad_despues_usd: utilidadDespues,
        por_cobrar_usd: porCobrarUsdTotal,
        utilidad_cobrada_usd: utilidadCobrada,
        // Con su parte de la reserva de overhaul (20-oct-2026, invariante
        // 99; desde el 9-nov-2026, invariante 125, la cascada ya la restó y
        // `monto_*` es su % de la utilidad cobrada); desde el 21-oct-2026
        // (invariante 100) con lo entregado / por entregar por socio.
        socios: sociosPayload,
        // LA CASCADA EN PESOS (18-oct-2026, API 0.0.94, invariante 92),
        // ADITIVA: la misma cascada con lo que el libro ya tiene en pesos.
        // pyservices la pinta como la PRINCIPAL (con `balance_en_pesos`) y
        // deja la USD como informativa. Va ANTES de las llaves que los specs
        // fijan como las últimas del bloque (`comisiones_usd`,
        // `utilidad_antes_comisiones_usd` y `otros_ingresos_avion_usd`):
        // pydantic no depende del orden.
        utilidad_antes_mxn: utilidadAntesMxn,
        combustible_mxn: combustibleMxn,
        gastos_indirectos_mxn: indirectosMxn,
        refacciones_mxn: refaccionesMxn,
        otros_mxn: otrosMxn,
        permisos_mxn: permisosMxn,
        otros_ingresos_avion_mxn: otrosIngresosAvionMxn,
        utilidad_despues_mxn: utilidadDespuesMxn,
        por_cobrar_mxn: porCobrarMxnTotal,
        utilidad_cobrada_mxn: utilidadCobradaMxn,
        // RESERVA DE OVERHAUL (19-oct-2026, API 0.0.98, invariante 96;
        // ADITIVA, nunca en EXTERNOS); desde el 9-nov-2026 (invariante 125)
        // RESTA EN LA CASCADA y lo dice `reserva_overhaul_en_cascada`.
        ...(reservaBalance ?? {}),
        // ENTREGAS A SOCIOS DEL AVIÓN (21-oct-2026, invariante 100;
        // ADITIVAS, solo con la cuenta corriente disponible): Σ entregado y
        // Σ por entregar de `socios[]`, en pesos.
        ...(entregasAvion ?? {}),
        ...(libroConReglaComisiones
          ? {
              comisiones_mxn: comisionesMxnPeriodo,
              utilidad_antes_comisiones_mxn: round2(
                utilidadAntesMxn + comisionesMxnPeriodo,
              ),
            }
          : {}),
        // COMISIONES EN LA CASCADA DEL GENERAL (7-oct-2026, API 0.0.66,
        // ADITIVOS al final, SOLO con filas de la vigencia): el general ya
        // no pinta la columna COMISIONES en su hoja de vuelos (viven en
        // «otros movimientos»), así que su cascada muestra «antes de
        // comisiones» − «(−) COMISIONES» = `utilidad_antes_usd` de siempre.
        // Los números de abajo (después, cobrada, socios) NO cambian.
        ...(libroConReglaComisiones
          ? {
              comisiones_usd: round2(comisionesUsdPeriodo),
              utilidad_antes_comisiones_usd: round2(
                utilidadAntes + round2(comisionesUsdPeriodo),
              ),
            }
          : {}),
        // ADITIVA (13-oct-2026, API 0.0.75, invariante 67), ÚLTIMA llave del
        // bloque: el TOTAL USD de la hoja «Otros ingresos» que
        // `utilidad_despues_usd` YA suma (línea «(+) OTROS INGRESOS USD»).
        otros_ingresos_avion_usd: hojaOtrosIngresos.usd,
      },
      pendientes,
      // ADITIVA (12-oct-2026, API 0.0.73, invariante 58), la misma llave que
      // la de «otros movimientos» del general: el libro INDIVIDUAL no trae
      // esa pestaña y la nota del pago al vendedor de su hoja de vuelos
      // cambia solo con esta bandera raíz (pyservices). Viaja SIEMPRE.
      sin_provision_vendedor: true as const,
      // ADITIVA (13-oct-2026, API 0.0.74, invariante 60): la columna FACTURA
      // VUELATOUR dice «Pendiente de factura» / «No lleva factura» / vacío =
      // sin cobros según los cobros y la solicitud del vuelo (fuente única
      // `facturasDeVuelos`); pyservices cambia SOLO la nota al pie de la hoja
      // maestra. Viaja SIEMPRE (libro individual y `aviones[]` del general;
      // el consolidado FLOTA la lleva aparte, en `xlsxGeneral`).
      factura_vuelatour_segun_cobros: true as const,
      // ADITIVA (14-oct-2026, API 0.0.77, invariante 60), justo después de
      // la anterior: «un anticipo devuelto no lleva factura» — la columna
      // dice «No lleva factura» también cuando el dinero se devolvió
      // completo. pyservices cambia SOLO la nota al pie de la hoja maestra
      // (sin ella, las dos notas de siempre). Viaja SIEMPRE (libro
      // individual, `aviones[]` y, aparte, el consolidado FLOTA).
      factura_vuelatour_devolucion: true as const,
      // ADITIVA (18-oct-2026, API 0.0.94, invariante 92): el bloque
      // `balance` trae su cascada EN PESOS (`*_mxn` y `socios[].monto_mxn`);
      // con esta bandera pyservices pinta los pesos como lo principal y los
      // dólares como informativos. Viaja SIEMPRE (libro individual y cada
      // `aviones[]` del general; el consolidado FLOTA no la lleva: su bloque
      // `balance` no se pinta). Va ANTES de las llaves que los specs fijan
      // como últimas.
      balance_en_pesos: true as const,
      // ADITIVA (19-oct-2026, API 0.0.98, invariante 96): los dólares del
      // libro salen GASTO POR GASTO (la misma conversión del reparto): con
      // ella pyservices escribe como VALOR las celdas USD que antes eran
      // fórmula «÷ T.C.». Viaja SIEMPRE.
      usd_por_gasto: true as const,
      // ADITIVA (13-oct-2026, API 0.0.74, invariante 61): la comisión del
      // vendedor resta SOLO como gasto real (COMISIONES = banco + pago real
      // capturado; sin gasto, solo la bancaria). pyservices cambia con ella
      // solo textos. Viaja SIEMPRE (libro individual y `aviones[]`; el
      // consolidado FLOTA la lleva aparte, en `xlsxGeneral`).
      comision_vendedor_solo_gasto_real: true as const,
      // ADITIVA (13-oct-2026, API 0.0.75, invariante 67), ÚLTIMA llave: la
      // hoja «Otros ingresos» de este avión. Viaja SIEMPRE (EXTERNOS y un
      // avión sin ingresos: `{filas: [], total_mxn: 0, usd: 0}`); con ella
      // pyservices pinta la pestaña y la línea «(+) OTROS INGRESOS USD».
      otros_ingresos_avion: hojaOtrosIngresos,
      // CIERRE DE MES (16-oct-2026, API 0.0.88, invariante 89; ADITIVO, solo
      // con la migración): estado del mes y los vuelos que pasan / vienen /
      // pasarían. Sin la migración la llave no viaja (0.0.87).
      ...(cierreLibro ? { cierre: cierreLibro } : {}),
      // AFAC POR VUELO (16-oct-2026, API 0.0.89, invariante 90; ADITIVO,
      // ÚLTIMA llave, SOLO con ≥ 1 gasto marcado «Pago de AFAC»): los PERMISO
      // que paga VuelaTour, fuera de la hoja «permisos». Sin marcados la
      // llave no viaja (libro byte a byte).
      ...(hojaPagosAfac ? { pagos_afac: hojaPagosAfac } : {}),
    };
  }

  /**
   * Cargas de combustible del periodo SIN avión: invisibles para el balance
   * de todos los aviones Y para el reparto (que filtra aeronave_id crudo).
   * Se gritan al frente del consolidado — asignarles avión es el paso #1.
   */
  private async pendienteGasSinAvion(
    desde: string,
    hasta: string,
  ): Promise<string[]> {
    const { data, error } = await this.supabase.service
      .from('gasto')
      .select(
        'monto, moneda, escala_id, aeronave_id, escala:escala_id(aeronave_id), vuelo:vuelo_id(es_externo, aeronave_id)',
      )
      .eq('categoria', 'GAS')
      .is('aeronave_id', null)
      .gte('fecha_gasto', desde)
      .lte('fecha_gasto', hasta);
    if (error) throw new Error(error.message);
    // El GAS de un vuelo EXTERNO sin avión NO está perdido: vive en la hoja
    // "combustible" del libro EXTERNOS del mes del vuelo (verificación
    // 28-ago). Mismo filtro en "Otros movimientos" y en el pre-cierre.
    const filas = ((data ?? []) as Array<Record<string, unknown>>).filter(
      (g) => !esVueloExternoSinAvion(vueloEmbebido(g)),
    );
    // Sin avión SELLADO pero con tramo/vuelo que sí resuelve un avión
    // (`avionDelGasto`, verificación 28-ago): la hoja "combustible" de ese
    // avión ya las carga — no están perdidas, pero el pre-cierre sigue
    // marcándolas "sin avión" hasta que se selle la aeronave.
    const resueltas = filas.filter((g) => avionDeGastoEmbebido(g) != null);
    const perdidas = filas.filter((g) => avionDeGastoEmbebido(g) == null);
    const out: string[] = [];
    if (perdidas.length > 0) {
      out.push(
        `FLOTA: ${perdidas.length} carga(s) de combustible SIN avión por ${resumenMontosPorMoneda(
          perdidas,
        )} — no aparecen en el balance de ningún avión ni en el reparto; asígnales aeronave en Combustibles`,
      );
    }
    if (resueltas.length > 0) {
      out.push(
        `FLOTA: ${resueltas.length} carga(s) de combustible sin avión SELLADO por ${resumenMontosPorMoneda(
          resueltas,
        )} — el balance las atribuye al avión de su tramo/vuelo (hoja "combustible"), pero el pre-cierre las sigue marcando sin avión: sella la aeronave en Combustibles`,
      );
    }
    return out;
  }

  /**
   * Red de seguridad (verificación 28-ago): gastos del periodo (eje
   * fecha_gasto) ligados a un vuelo SIN avión que no cae en NINGÚN libro.
   * Todos los libros (EXTERNOS incluido) y "Otros movimientos" filtran por
   * fecha_vuelo: un externo SIN fecha (prod: #166 COTIZADO con $1,595.37 de
   * gastos) no entra a ningún mes y, sin este aviso, su dinero desaparecía
   * en silencio. Un externo CON fecha en otro mes NO se avisa (vive en el
   * EXTERNOS de ese mes). Un vuelo sin avión que no es externo es imposible
   * por CHECK — se cubre por defensa. El GAS sellado a un avión de flota sí
   * vive (hoja combustible de ese avión, eje fecha_gasto): fuera.
   */
  private async pendienteGastosVueloSinLibro(
    desde: string,
    hasta: string,
  ): Promise<string[]> {
    const { data, error } = await this.supabase.service
      .from('gasto')
      .select(
        'categoria, monto, moneda, aeronave_id, vuelo:vuelo_id!inner(folio, aeronave_id, es_externo, fecha_vuelo)',
      )
      .is('vuelo.aeronave_id', null)
      .gte('fecha_gasto', desde)
      .lte('fecha_gasto', hasta);
    if (error) throw new Error(error.message);
    const filas = ((data ?? []) as Array<Record<string, unknown>>).filter(
      (g) => {
        const v = vueloEmbebido(g);
        if (v == null || v.aeronave_id != null) return false;
        if (g.categoria === 'GAS' && g.aeronave_id != null) return false;
        return v.es_externo !== true || v.fecha_vuelo == null;
      },
    );
    if (filas.length === 0) return [];
    const folios = [
      ...new Set(
        filas.map((g) => {
          const v = vueloEmbebido(g);
          const f = v?.folio;
          const folio =
            typeof f === 'number' || typeof f === 'string' ? `#${f}` : '#¿?';
          const motivo =
            v?.es_externo === true ? 'externo sin fecha de vuelo' : 'sin avión';
          return `${folio}: ${motivo}`;
        }),
      ),
    ].join(', ');
    return [
      `FLOTA: ${filas.length} gasto(s) por ${resumenMontosPorMoneda(
        filas,
      )} de vuelos que no caen en ningún libro de este periodo (${folios}) — asigna fecha en Detalle del vuelo`,
    ];
  }

  /**
   * Hoja "refacciones" del GENERAL (29-ago): completa cada fila con el
   * COSTO de la salida de cardex ligada (el GUARDADO en su fila: último
   * precio de compra — `costoDeSalida`, fuente única del inventario) y la
   * VENTA al avión (= el monto del gasto, ya en MXN en la fila); pyservices
   * pinta GANANCIA = venta − costo. Solo el general las lleva; el libro
   * individual pinta la hoja sin estas columnas. Conversión del costo con el
   * MISMO T.C. con que la fila convirtió la VENTA (25-sep-2026: el
   * `tc_gasto` de SU gasto, adjuntado por índice, o el TC promedio del
   * libro; antes el `tc_usd_mxn` del movimiento, que hoy da idéntico en las
   * 13 salidas históricas y que la migración 20260925000003 cambiaría);
   * sin ningún TC el costo queda VACÍO — jamás un número falso. Una salida
   * para TODA LA FLOTA (para_flota) se prorrateó 1/N entre los aviones
   * activos: su costo sigue la MISMA proporción del monto de cada gasto
   * ligado (Σ partes == costo de la salida). Lógica pura en
   * `refacciones-costo.util.ts` (con spec).
   */
  private async llenarCostoVentaRefacciones(
    libros: BalanceAvionPayload[],
  ): Promise<void> {
    const movIds = [
      ...new Set(
        libros
          .flatMap((p) => p.refacciones?.filas ?? [])
          .map((f) => f.inventario_movimiento_id)
          .filter((x): x is string => !!x),
      ),
    ];
    if (movIds.length === 0) return;
    const sb = this.supabase.service;
    const { data: movs, error } = await sb
      .from('inventario_movimiento')
      .select(
        'id, cantidad, moneda, costo_unitario_usd, costo_unitario_mxn, tc_usd_mxn, para_flota',
      )
      .in('id', movIds);
    if (error) throw new Error(error.message);
    const movPorId = new Map(
      ((movs ?? []) as Array<Record<string, unknown>>).map((m) => [
        m.id as string,
        m,
      ]),
    );
    // Σ monto NATIVO de TODOS los gastos ligados a cada movimiento
    // para_flota (todos comparten la moneda del movimiento): base del
    // prorrateo del costo.
    const idsFlota = [...movPorId.values()]
      .filter((m) => m.para_flota === true)
      .map((m) => m.id as string);
    const sumaMontoPorMov = new Map<string, number>();
    if (idsFlota.length > 0) {
      const { data: hermanos, error: hErr } = await sb
        .from('gasto')
        .select('inventario_movimiento_id, monto')
        .in('inventario_movimiento_id', idsFlota);
      if (hErr) throw new Error(hErr.message);
      for (const g of (hermanos ?? []) as Array<Record<string, unknown>>) {
        const mid = g.inventario_movimiento_id as string;
        sumaMontoPorMov.set(
          mid,
          (sumaMontoPorMov.get(mid) ?? 0) + (num(g.monto) ?? 0),
        );
      }
    }
    for (const p of libros) {
      for (const f of p.refacciones?.filas ?? []) {
        const movId = f.inventario_movimiento_id ?? null;
        const mov = movId ? movPorId.get(movId) : undefined;
        // VENTA al avión = el monto del gasto (la fila ya lo trae en MXN).
        f.venta_mxn = f.monto_mxn;
        if (!mov || !movId) continue;
        const costo = costoMxnDeFilaRefaccion({
          mov: {
            cantidad: num(mov.cantidad) ?? 0,
            moneda: typeof mov.moneda === 'string' ? mov.moneda : null,
            costo_unitario_usd: num(mov.costo_unitario_usd) ?? 0,
            costo_unitario_mxn: num(mov.costo_unitario_mxn),
            tc_usd_mxn: num(mov.tc_usd_mxn),
            para_flota: mov.para_flota,
          },
          fila: f,
          tcPromedio: p.tc_promedio,
          sumaMontoFlota: sumaMontoPorMov.get(movId) ?? 0,
        });
        if (costo === undefined) continue; // sin TC: costo vacío
        f.costo_mxn = costo;
      }
    }
  }

  /**
   * Gastos de EMPRESA del periodo (29-ago-2026; regla ampliada el
   * 11-sep-2026) — FUENTE ÚNICA para la hoja "otros gastos" del general
   * (antes "gastos VuelaTour", 1-sep-2026) Y las filas sueltas de "Otros
   * movimientos" (una sola lectura; el dinero aparece UNA vez).
   *
   * Dos universos que se UNEN sin duplicar (dedupe por id):
   *  1. **Por CATEGORÍA (11-sep-2026, LA CATEGORÍA MANDA)**: todo gasto de
   *     `CAT_EMPRESA` (OTRO, NOMINA, GASOLINA, FIJO, VISITA) del periodo,
   *     CON o SIN vuelo, CON o SIN avión sellado. Es gasto de VuelaTour:
   *     ya no resta en la fila del vuelo ni en las hojas del avión. El
   *     vuelo queda como REFERENCIA en el detalle ("· vuelo #123").
   *  2. **Sueltos de siempre**: gastos sin vuelo NI avión de cualquier otra
   *     categoría (PERSONAL_DUENO fuera — dinero personal del dueño; GAS
   *     fuera — fila propia "gas sin avión" en Otros movimientos).
   *
   * Eje del periodo: `fecha_gasto` (el mismo del reparto, el Libro Dinero y
   * la conciliación), NO la fecha del vuelo.
   *
   *  - `empresa`: los que nadie reparte (≠ TUAS) + el REMANENTE de un
   *    reparto manual parcial (los parciales viven en las hojas de sus
   *    aviones; Σ < monto ⇒ el resto es de la empresa) → hoja "otros
   *    gastos": egresos de VuelaTour, FUERA de toda cascada por avión.
   *  - `tuasSueltos`: TUAS sin vuelo sin avión sin reparto — regla 7
   *    (28-ago): no restan en ninguna hoja; su único lugar sigue siendo la
   *    fila suelta "tuas sin vuelo" de "Otros movimientos".
   *  - `otrosMovimientosSueltos` (23-oct-2026, invariante 107): «Otros
   *    movimientos (VuelaTour)» sin vuelo ni avión — NO van a «otros gastos»
   *    (no son de EMPRESA): su lugar es la fila suelta «otros movimientos sin
   *    vuelo» de «Otros movimientos» (los que traen avión sellado los lee
   *    aparte `buildOtrosMovimientos`, como los TUAS).
   *  - `nominaSinRepartir` (16-oct-2026, API 0.0.90, invariante 91): NÓMINA
   *    SIN ninguna parte de reparto ⇒ NO va a `empresa` (no entra a ningún
   *    balance hasta repartirla en el módulo Nómina); solo alimenta el aviso
   *    «Nómina sin repartir: …» de `consolidado.pendientes`. La repartida,
   *    como siempre (parciales a los aviones; remanente a `empresa`).
   */
  private async gastosEmpresaYSueltos(
    desde: string,
    hasta: string,
  ): Promise<{
    empresa: GastoRow[];
    tuasSueltos: GastoRow[];
    pagosAfac: GastoRow[];
    nominaSinRepartir: GastoRow[];
    otrosMovimientosSueltos: GastoRow[];
  }> {
    const sb = this.supabase.service;
    // `vuelo:vuelo_id(folio)` = solo traza para el detalle; `medio_pago` +
    // `tarjeta_terminacion` alimentan la columna PAGO de la hoja.
    // `es_pago_afac` (invariante 90) solo con la migración 20261016000005.
    const COLS = `id, vuelo_id, aeronave_id, categoria, monto, moneda, tc_gasto, fecha_gasto, notas, lugar, medio_pago, tarjeta_terminacion${colPagoAfac(
      await afacRealDisponible(sb),
    )}, proveedor:proveedor_id(nombre), vuelo:vuelo_id(folio)`;
    // PostgREST corta en `max-rows` (1000 en Supabase) SIN avisar: un
    // periodo largo dejaría gastos fuera de la hoja y el dinero
    // DESAPARECERÍA en silencio (lo contrario de la regla del libro). Las dos
    // lecturas van paginadas (mismo patrón que el catálogo de clientes).
    const PAGINA = 1000;
    const leerPaginado = async (
      pagina: (
        rangoDesde: number,
        rangoHasta: number,
      ) => PromiseLike<{
        data: unknown[] | null;
        error: { message: string } | null;
      }>,
    ): Promise<Array<Record<string, unknown>>> => {
      const todo: Array<Record<string, unknown>> = [];
      for (let i = 0; ; i += PAGINA) {
        const { data, error } = await pagina(i, i + PAGINA - 1);
        if (error) throw new Error(error.message);
        const filas = (data ?? []) as Array<Record<string, unknown>>;
        todo.push(...filas);
        if (filas.length < PAGINA) break;
      }
      return todo;
    };
    const [porCategoria, sueltosCrudos] = await Promise.all([
      // (1) LA CATEGORÍA MANDA: con vuelo, con avión o sin nada.
      leerPaginado((a, b) =>
        sb
          .from('gasto')
          .select(COLS)
          .in('categoria', [...CAT_EMPRESA])
          // La tienda es otro negocio (invariante 153): sus gastos no son
          // «otros gastos» de VuelaTour.
          .neq(COLUMNA_UNIDAD_NEGOCIO, UNIDAD_TIENDA)
          .gte('fecha_gasto', desde)
          .lte('fecha_gasto', hasta)
          .order('fecha_gasto', { ascending: true })
          .order('id', { ascending: true })
          .range(a, b),
      ),
      // (2) Sueltos de siempre (TUAS incluidos: se separan abajo).
      leerPaginado((a, b) =>
        sb
          .from('gasto')
          .select(COLS)
          .is('vuelo_id', null)
          .is('aeronave_id', null)
          .neq('categoria', 'PERSONAL_DUENO')
          .neq('categoria', 'GAS')
          .neq(COLUMNA_UNIDAD_NEGOCIO, UNIDAD_TIENDA)
          .gte('fecha_gasto', desde)
          .lte('fecha_gasto', hasta)
          .order('fecha_gasto', { ascending: true })
          .order('id', { ascending: true })
          .range(a, b),
      ),
    ]);
    // Un gasto de empresa SIN vuelo ni avión sale en las DOS consultas: el
    // dinero entra UNA sola vez (dedupe por id; sin id, defensa por índice).
    const porId = new Map<string, Record<string, unknown>>();
    let sinId = 0;
    for (const g of [...porCategoria, ...sueltosCrudos]) {
      const id = typeof g.id === 'string' ? g.id : `sin-id-${sinId++}`;
      if (!porId.has(id)) porId.set(id, g);
    }
    const sueltos = [...porId.values()].sort((a, b) =>
      String(a.fecha_gasto ?? '').localeCompare(String(b.fecha_gasto ?? '')),
    );
    const empresa: GastoRow[] = [];
    const tuasSueltos: GastoRow[] = [];
    // PERMISO SIN vuelo ni avión marcado «Pago de AFAC» (invariante 90): el
    // único marcado que llega a esta lectura. Lo paga VuelaTour como
    // comprobante de los costos reales por vuelo: NO va a «otros gastos»
    // (no egresa dos veces) sino al resumen AFAC de «otros movimientos».
    const pagosAfac: GastoRow[] = [];
    // NÓMINA SIN REPARTIR (16-oct-2026, API 0.0.90, invariante 91): solo la
    // nómina REPARTIDA cuenta (sus parciales en «Gastos Indirectos» de cada
    // avión y su remanente, si lo hay, aquí con la regla de siempre); sin
    // ninguna parte NO va a «otros gastos» ni a ningún libro — se junta
    // aparte para el aviso del consolidado del general.
    const nominaSinRepartir: GastoRow[] = [];
    // «OTROS MOVIMIENTOS (VUELATOUR)» sin vuelo ni avión (23-oct-2026,
    // invariante 107): egreso de VuelaTour de la hoja «otros movimientos»;
    // NO es de EMPRESA, así que no va a «otros gastos» (se egresaría en dos
    // hojas del mismo libro): fila suelta de la pestaña.
    const otrosMovimientosSueltos: GastoRow[] = [];
    if (sueltos.length === 0)
      return {
        empresa,
        tuasSueltos,
        pagosAfac,
        nominaSinRepartir,
        otrosMovimientosSueltos,
      };
    // El reparto manual GANA: un gasto repartido ya vive en los libros de
    // sus aviones — aquí solo entra lo que nadie reclama.
    const repartos = await fetchRepartos(
      sb,
      sueltos.map((g) => g.id as string),
    );
    const fmt = (n: number) =>
      round2(n).toLocaleString('es-MX', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });
    // Referencia del vuelo en el detalle (11-sep-2026): traza para que nadie
    // crea que el gasto se perdió — el dinero NO es del vuelo ni del avión.
    const referenciaVuelo = (g: Record<string, unknown>): string | null => {
      if (g.vuelo_id == null) return null;
      const v = embebido<{ folio?: unknown }>(
        g.vuelo as { folio?: unknown } | { folio?: unknown }[] | null,
      );
      const folio = v?.folio;
      return typeof folio === 'number' || typeof folio === 'string'
        ? `vuelo #${folio}`
        : 'vuelo sin folio';
    };
    for (const g of sueltos) {
      const fila = { ...(g as unknown as GastoRow) };
      fila.referencia_detalle = referenciaVuelo(g);
      const partes = repartos.get(g.id as string) ?? [];
      if (partes.length === 0) {
        // TUAS sin vuelo (regla 7): no restan en ninguna hoja — fila
        // suelta de "Otros movimientos" (su único lugar).
        if (fila.categoria === 'TUAS') tuasSueltos.push(fila);
        else if (esPagoAfac(fila)) pagosAfac.push(fila);
        else if (fila.categoria === CATEGORIA_NOMINA)
          nominaSinRepartir.push(fila);
        // «Otros movimientos (VuelaTour)» (invariante 107): fila suelta de
        // «Otros movimientos», jamás «otros gastos».
        else if (fila.categoria === CATEGORIA_OTROS_MOVIMIENTOS)
          otrosMovimientosSueltos.push(fila);
        else empresa.push(fila);
        continue;
      }
      // Reparto PARCIAL: los parciales viven en las hojas de sus aviones;
      // el remanente (Σ < monto) es de la EMPRESA — misma moneda del gasto.
      const asignado = partes.reduce((a, x) => a + (num(x.monto) ?? 0), 0);
      const remanente = round2((num(fila.monto) ?? 0) - asignado);
      if (remanente > 0) {
        const nota = (fila.notas ?? '').split('\n')[0].trim();
        empresa.push({
          ...fila,
          monto: remanente,
          es_remanente_reparto: true,
          notas: [
            nota || null,
            `remanente de reparto: $${fmt(remanente)} de $${fmt(
              num(fila.monto) ?? 0,
            )} ${fila.moneda ?? 'MXN'} (los parciales viven en las hojas de sus aviones)`,
          ]
            .filter(Boolean)
            .join(' · '),
        });
      }
    }
    return {
      empresa,
      tuasSueltos,
      pagosAfac,
      nominaSinRepartir,
      otrosMovimientosSueltos,
    };
  }

  /**
   * Colapsa las filas (una por concepto) de un vuelo de "Otros movimientos"
   * en UNA sola: ingresos sumados / egresos sumados, y el detalle en
   * `nota_ingreso` / `nota_egreso` (comentario de la celda en el Excel).
   * Un concepto sin MXN (USD sin TC) NO se suma: se marca en el concepto y
   * queda listado en la nota sin monto. El remanente = ingreso − egreso.
   */
  private colapsarFilasDeVuelo(
    filasVuelo: BalanceOtroMovimientoFilaPayload[],
    fmt: (n: number) => string,
  ): BalanceOtroMovimientoFilaPayload {
    const tipoDe = (c: string): string => {
      const t = c.toLowerCase();
      if (t.startsWith('tua')) return 'TUAs';
      if (t.startsWith('viáticos pernocta')) return 'pernocta';
      if (t.startsWith('iva')) return 'IVA';
      if (t.startsWith('viáticos') || t.startsWith('viaticos'))
        return 'pernocta';
      if (t.startsWith('sobrecobro')) return 'sobrecobro';
      // Extensión de horario PAGADA (1-oct-2026): su propio tipo en la nota
      // del egreso (antes de que el genérico la parta en «extensión»).
      if (
        t.startsWith('extensión de horario') ||
        t.startsWith('extension de horario')
      )
        return 'extensión de horario';
      if (t.startsWith('hotel')) return 'hotel';
      // Comisión del VENDEDOR (regla A) y su pago: ANTES del genérico
      // "comisión…", que está reservado a la comisión BANCARIA.
      if (
        t.startsWith('pago comisión vendedor') ||
        t.startsWith('pago comision vendedor')
      )
        return 'pago comisión vendedor';
      if (
        t.startsWith('comisión vendedor') ||
        t.startsWith('comision vendedor')
      )
        return 'comisión vendedor';
      if (t.startsWith('comisión') || t.startsWith('comision'))
        return 'comisión bancaria';
      if (t.startsWith('ajuste')) return 'ajuste';
      return c.includes('extra') || /^(espera|catering|transfer)/.test(t)
        ? 'extras'
        : t.split(' ')[0];
    };
    const lado = (
      key: 'ingreso' | 'egreso',
    ): {
      concepto: string | null;
      monto: number | null;
      fecha: string | null;
      nota: string | null;
    } => {
      const cKey = `concepto_${key}` as const;
      const mKey = `${key}_mxn` as const;
      const fKey = `fecha_${key}` as const;
      const rows = filasVuelo.filter((f) => f[cKey]);
      if (rows.length === 0)
        return { concepto: null, monto: null, fecha: null, nota: null };
      const conMonto = rows.filter((f) => f[mKey] != null);
      const sinTc = rows.filter(
        (f) => f[mKey] == null && !/referencia, no suma/.test(f[cKey] ?? ''),
      );
      const monto =
        conMonto.length > 0
          ? round2(conMonto.reduce((a, f) => a + (f[mKey] ?? 0), 0))
          : null;
      const tipos = [...new Set(rows.map((f) => tipoDe(f[cKey] ?? '')))];
      const concepto =
        rows.length === 1
          ? rows[0][cKey]
          : `${tipos.join(' + ')}${key === 'ingreso' ? ' con IVA' : ''} · ${rows.length} conceptos (ver nota)${
              sinTc.length ? ' (parcial: USD sin TC)' : ''
            }`;
      const fecha =
        rows
          .map((f) => f[fKey])
          .filter((x): x is string => !!x)
          .sort()[0] ?? null;
      const nota = rows
        .map(
          (f) =>
            `${f[cKey] ?? ''} = ${f[mKey] != null ? `$${fmt(f[mKey] ?? 0)}` : '—'}`,
        )
        .join('\n');
      return { concepto, monto, fecha, nota };
    };
    const ing = lado('ingreso');
    const egr = lado('egreso');
    const base = filasVuelo[0];
    return {
      clave: base.clave,
      // CLAVES SIN APODO (invariante 106): cliente, consecutivo y ruta del
      // vuelo, los mismos de las filas que se colapsan.
      cliente: base.cliente ?? null,
      consecutivo_cliente: base.consecutivo_cliente ?? null,
      avion_color: base.avion_color,
      estado: base.estado,
      fecha_vuelo: base.fecha_vuelo,
      ruta: base.ruta ?? null,
      factura: base.factura,
      concepto_ingreso: ing.concepto,
      ingreso_mxn: ing.monto,
      fecha_ingreso: ing.fecha,
      nota_ingreso: ing.nota,
      concepto_egreso: egr.concepto,
      egreso_mxn: egr.monto,
      fecha_egreso: egr.fecha,
      nota_egreso: egr.nota,
      remanente_mxn:
        ing.monto == null && egr.monto == null
          ? null
          : round2((ing.monto ?? 0) - (egr.monto ?? 0)),
    };
  }

  /**
   * Pestaña "Otros movimientos" del Balance GENERAL (28-ago, réplica de la
   * hoja manual "dinero otros ingresos" del cliente): por vuelo, los
   * conceptos cobrados al cliente (líneas TUAS/EXTRA/PERNOCTA/
   * COMISION_VENDEDOR del desglose canónico v1.3, en MXN con el TC de
   * venta) apareados con lo PAGADO solo cuando el mapeo es ESTRUCTURAL —
   * TUAS ↔ gastos TUAS + TUA embebido (trasladosEmbebidosDeGasto, misma
   * regla del Libro Dinero), EXTRA de extensión ↔ extensión de horario
   * pagada (1-oct-2026, la otra mitad de los traslados embebidos; sin línea
   * cobrada ⇒ solo-egreso), PERNOCTA ↔ gastos HOTEL del vuelo (solo REFERENCIA: el
   * hotel ya resta en PILOTO del avión), comisión bancaria de los cobros ↔
   * línea BillPocket, COMISIÓN DEL VENDEDOR ↔ su pago al vendedor (regla A,
   * 28-ago tarde; invariante 31 desde el 28-sep-2026: los gastos
   * `COMISION_VENDEDOR` del vuelo —el GASTO REAL, con «faltan/excede» si no
   * cuadra—; sin ninguno, desde el 12-oct-2026 (API 0.0.73, invariante 58)
   * la línea queda SIN egreso —hasta el 0.0.72 llevaba la PROVISIÓN por el
   * mismo monto con fecha del vuelo—; desde el 13-oct-2026 (API 0.0.74,
   * invariante 61), en los vuelos COMPLETADOS de la regla de comisiones el
   * pago real lo carga el avión en su columna COMISIONES y aquí sale
   * apareado con egreso $0.00 «· a cargo del avión …»; fuente única
   * `pago-vendedor.util.ts`). El resto de conceptos
   * queda como filas adyacentes por clave (el equipo los lee juntos; el
   * sistema jamás afirma un apareo que no puede garantizar).
   * Además: filas SUELTAS con el dinero hoy invisible en este Excel — GAS
   * sin avión y TUAS sin vuelo. (29-ago: los gastos de EMPRESA — sin vuelo
   * NI avión NI reparto, y los remanentes de reparto — ya NO salen aquí:
   * viven en la hoja "otros gastos" del general (antes "gastos
   * VuelaTour"), `empresaYSueltos`
   * viene de la MISMA lectura — el dinero aparece UNA vez.)
   *
   * Reglas 28-ago (6 y 7): el ingreso de VUELATOUR (TUAS + extras +
   * pernocta + comisión del vendedor + su IVA) sale de
   * particionIngresoVuelo — la MISMA fuente que la venta del avión de la
   * hoja maestra — y una fila de cierre por vuelo ("iva y redondeo de
   * tuas/extras") garantiza Σ venta del avión + Σ ingresos de esta pestaña
   * == Σ total del cliente — identidad que EXCLUYE a los vuelos CANCELADO
   * (regla 28-ago tarde: su venta = cobros retenidos, sin partición; nada
   * de su cotización es ingreso de nadie — tampoco la comisión del
   * vendedor). El TUA PAGADO no resta en ninguna hoja por avión: esta
   * pestaña es su único lugar (apareado con la línea TUAS cobrada,
   * solo-egreso sin ella, suelto sin vuelo). Esta pestaña es POR VUELO: en
   * vuelos multi-avión (regla B) nada se reparte aquí.
   *
   * Universo: los MISMOS vuelos que la hoja maestra (TODOS los estados —
   * CANCELADO/COTIZADO/RESERVA incluidos — y el mismo K de venta vía
   * tcOficialPorVuelos); cada fila por vuelo lleva `estado` para que el
   * Excel pinte los cancelados. Un CANCELADO NO emite líneas de ingreso
   * (TUAS/extras/pernocta, IVA, sobrecobro): su dinero real ya es venta del
   * avión en la maestra; SÍ conserva sus egresos (TUA pagado, comisión
   * bancaria de sus cobros) como filas de solo-egreso, como cualquier
   * vuelo. Los vuelos EXTERNOS (con o sin avión) son
   * un vuelo más (regla 28-ago tarde): su venta, el costo del operador y
   * sus gastos viven en la hoja maestra (libro del avión de referencia o
   * libro EXTERNOS del general); aquí solo sus TUAs/extras/pernocta, el
   * sobrecobro y la comisión bancaria, como en cualquier vuelo.
   *
   * «OTROS MOVIMIENTOS (VUELATOUR)» como gasto (23-oct-2026, API 0.0.106,
   * invariante 107; pedido del cliente: «Falta la opción de agregar un gasto
   * a la hoja de "otros movimientos" en el balance general»): cada gasto
   * `OTROS_MOVIMIENTOS` ligado a un vuelo es una línea de SOLO-egreso del
   * bloque de su vuelo (concepto de la oficina, fecha del gasto, pesos como
   * las «tuas pagadas»); sin vuelo, fila suelta «otros movimientos sin vuelo»
   * (con la matrícula delante si trae avión sellado). Entra al bloque
   * VUELATOUR como la TUA; ningún libro por avión lo cuenta (fuente única de
   * la gramática: `common/otros-movimientos.util.ts`).
   *
   * Las filas «AFAC · matrícula» (13-oct-2026, invariante 62) NO se arman
   * aquí: las anexa `payloadGeneral` desde los libros (esta función no los
   * conoce y su retorno es byte a byte el de siempre).
   *
   * Los INGRESOS ASIGNADOS A UN AVIÓN (13-oct-2026, API 0.0.75, invariante
   * 67) tampoco: cuentan en la hoja «Otros ingresos» de su libro y en su
   * cascada; aquí solo quedan los ingresos de VuelaTour (sin avión) y la
   * bandera `otros_ingresos_por_avion` lo dice.
   */
  private async buildOtrosMovimientos(
    desde: string,
    hasta: string,
    memoTc: Map<string, Promise<TipoCambioDetalle | null>>,
    // Subconjuntos de gastosEmpresaYSueltos (lectura compartida con la hoja
    // "otros gastos" del general): aquí solo se pintan los TUAS sueltos y,
    // desde el 23-oct-2026 (invariante 107), los «Otros movimientos
    // (VuelaTour)» sueltos (opcional: los specs de 4 argumentos no lo traen).
    empresaYSueltos: {
      empresa: GastoRow[];
      tuasSueltos: GastoRow[];
      pagosAfac?: GastoRow[];
      otrosMovimientosSueltos?: GastoRow[];
    },
    // Memo de etiquetas de factura que ya llenaron los libros del general
    // (30-sep-2026): aquí solo se consultan los vuelos que ningún libro
    // cargó — normalmente ninguno.
    memoFactura: Map<string, Promise<string | null>> = new Map(),
    // Bloque «VUELATOUR (empresa)» de la hoja «balance» (6-oct-2026): si
    // viene, se llena con el T.C. con que CADA fila regresa a USD, alineado
    // por índice con `filas` y `filas_sueltas`. NO viaja a pyservices (el
    // payload de la pestaña no cambia) y sin él no hay ni una consulta más.
    tcFilas?: TcFilasOtrosMovimientos,
    // COMISIONES A CARGO DEL AVIÓN (6-oct-2026, API 0.0.65): lo que cada
    // avión ya absorbió de cada vuelo (de las filas de los libros del
    // general, tal cual): la parte de la comisión bancaria y, desde el
    // 0.0.74 (invariante 61), el pago REAL del vendedor que ya resta en su
    // columna COMISIONES (la pestaña lo muestra con egreso $0.00 «a cargo
    // del avión …»). Sin él la pestaña es la de siempre.
    comisionesAvion?: ComisionesAvionOtrosMovimientos,
    // Ingresos de resultado SIN avión (13-oct-2026, API 0.0.75, invariante
    // 67): `payloadGeneral` los pasa de su ÚNICA lectura; sin ellos (specs
    // de 4 argumentos) se leen y se parten aquí. Los asignados a un avión
    // nunca llegan a esta pestaña.
    ingresosEmpresa?: IngresoParaLibro[],
  ): Promise<BalanceHojaOtrosMovimientosPayload> {
    const sb = this.supabase.service;
    const colOm = colPeriodoContable(await cierreMesDisponible(sb));
    const { data: vuelosData, error: vErr } = await sb
      .from('vuelo')
      .select(
        // `origen_iata`/`destino_iata` (invariante 106): respaldo de la
        // columna RUTA cuando el vuelo no tiene tramos (como la maestra).
        'id, folio, cliente_id, aeronave_id, estado, fecha_vuelo, fecha_solicitud, tc_usd_mxn, monto_total_usd, monto_total_mxn, subtotal_vuelo_usd, ajuste_final_usd, comision_vendedor_usd, comision_vendedor_nombre, iva_usd, iva_pct, tuas_usd, extras_total_usd, viaticos_pernocta_usd, calculo_snapshot, origen_iata, destino_iata, cliente:cliente_id(nombre)',
      )
      // MISMO universo que la hoja maestra (buildPayload): TODOS los
      // estados, CANCELADO/COTIZADO/RESERVA incluidos, externos con y sin
      // avión (regla 28-ago tarde: el externo es un vuelo más — su venta y
      // costo del operador viven en la maestra; aquí solo sus TUAs/extras
      // como los de todos). Filtrar por estado aquí hacía desaparecer del
      // general el TUA pagado de un cancelado. Los CANCELADO solo aportan
      // EGRESOS (regla 28-ago tarde: su venta = cobros retenidos, sin
      // partición; ver abajo). Cada fila viaja con `estado` y pyservices lo
      // pinta (CANCELADO en rojo).
      // CIERRE DE MES (invariante 89): por `fecha_contable` — los TUAs,
      // extras y comisiones de un vuelo diferido siguen a su dinero.
      .gte(colOm, `${desde}T00:00:00-05:00`)
      .lte(colOm, `${hasta}T23:59:59-05:00`)
      .order('fecha_vuelo', { ascending: true });
    if (vErr) throw new Error(vErr.message);
    const vuelos = (vuelosData ?? []) as Array<Record<string, unknown>>;
    const vueloIds = vuelos.map((v) => v.id as string);

    // TUA de oficina (13-oct-2026, invariante 66): la lee la consulta de
    // gastos de los vuelos (las «tuas pagadas» salen de ella).
    const colTua = colTuaIncluida(await tuaIncluidaDisponible(sb));
    const vacio = { data: [], error: null } as const;
    const [
      avionesRes,
      gastosRes,
      cobrosRes,
      facturasRes,
      gasRes,
      tuasSinVueloRes,
      otrosMovSinVueloRes,
      consecutivosCliente,
      escalasOmRes,
    ] = await Promise.all([
      sb.from('aeronave').select('id, matricula, color_calendario'),
      vueloIds.length
        ? sb
            .from('gasto')
            // `id`, `medio_pago` y el proveedor (23-oct-2026, invariante
            // 107): concepto y orden de las líneas «Otros movimientos
            // (VuelaTour)» del vuelo.
            .select(
              `id, vuelo_id, aeronave_id, categoria, monto, propina, moneda, tc_gasto, fecha_gasto, lugar, notas, medio_pago, valor_ia_extraido, proveedor:proveedor_id(nombre)${colTua}`,
            )
            .in('vuelo_id', vueloIds)
        : Promise.resolve(vacio),
      vueloIds.length
        ? sb
            .from('cobro_vuelo')
            .select(
              'vuelo_id, monto, moneda, tc_usd_mxn, fecha_cobro, comision_banco_monto',
            )
            .in('vuelo_id', vueloIds)
            .order('fecha_cobro', { ascending: true })
        : Promise.resolve(vacio),
      // FACTURA del vuelo (24-sep-2026): fuente única compartida con el
      // Libro Dinero — CFDI vivo → folio de la factura del servicio →
      // estatus manual. En lote y, desde el 30-sep-2026, con el memo de los
      // libros del general (la hoja principal ya la leyó: sin 2.ª consulta).
      this.etiquetasFacturaMemo(vueloIds, memoFactura),
      // (29-ago: los gastos de EMPRESA sin vuelo ni avión ya vienen leídos
      // en `empresaYSueltos` — lectura compartida con la hoja "otros
      // gastos" del general.)
      // GAS sin avión (mismo universo que pendienteGasSinAvion: el de un
      // externo sin avión se excluye abajo — vive en el libro EXTERNOS; el
      // que resuelve avión por su tramo/vuelo también — vive en la hoja
      // "combustible" de ese avión).
      sb
        .from('gasto')
        .select(
          'id, monto, moneda, tc_gasto, fecha_gasto, lugar, escala_id, aeronave_id, escala:escala_id(aeronave_id), vuelo:vuelo_id(es_externo, aeronave_id)',
        )
        .eq('categoria', 'GAS')
        .is('aeronave_id', null)
        .gte('fecha_gasto', desde)
        .lte('fecha_gasto', hasta)
        .order('fecha_gasto', { ascending: true }),
      // TUAS sin vuelo CON avión (regla 7, 28-ago): fuera de las hojas del
      // avión (solo aviso ahí) — aquí es su único lugar. Los TUAS sin
      // vuelo SIN avión ya vienen en `sueltos`.
      sb
        .from('gasto')
        .select(
          'id, aeronave_id, categoria, monto, moneda, tc_gasto, fecha_gasto, lugar, proveedor:proveedor_id(nombre)',
        )
        .eq('categoria', 'TUAS')
        .is('vuelo_id', null)
        .not('aeronave_id', 'is', null)
        .gte('fecha_gasto', desde)
        .lte('fecha_gasto', hasta)
        .order('fecha_gasto', { ascending: true }),
      // «Otros movimientos (VuelaTour)» sin vuelo CON avión sellado
      // (23-oct-2026, invariante 107): el avión solo informa (ningún libro
      // por avión lo cuenta) — aquí es su único lugar, como los TUAS. Los
      // sin avión ya vienen en `empresaYSueltos.otrosMovimientosSueltos`.
      sb
        .from('gasto')
        .select(
          'id, aeronave_id, categoria, monto, moneda, tc_gasto, fecha_gasto, lugar, notas, medio_pago, proveedor:proveedor_id(nombre)',
        )
        .eq('categoria', CATEGORIA_OTROS_MOVIMIENTOS)
        .is('vuelo_id', null)
        .not('aeronave_id', 'is', null)
        .gte('fecha_gasto', desde)
        .lte('fecha_gasto', hasta)
        .order('fecha_gasto', { ascending: true }),
      // CONSECUTIVO del vuelo por cliente (23-oct-2026, invariante 106):
      // columna propia de la pestaña; best-effort, todo o nada (nunca lanza).
      consecutivosClienteDeVuelos(sb, vueloIds),
      // Tramos de los vuelos de la pestaña (invariante 106): SOLO para la
      // columna RUTA («CUN-HOL-CUN», la misma concatenación que la hoja
      // maestra: tramos activos en orden; sin tramos, origen-destino).
      vueloIds.length
        ? sb
            .from('escala')
            .select('vuelo_id, orden, origen_iata, destino_iata, cancelada_at')
            .in('vuelo_id', vueloIds)
            .order('orden', { ascending: true })
        : Promise.resolve(vacio),
    ]);
    for (const r of [
      avionesRes,
      gastosRes,
      cobrosRes,
      gasRes,
      tuasSinVueloRes,
      otrosMovSinVueloRes,
      escalasOmRes,
    ]) {
      if (r.error) throw new Error(r.error.message);
    }
    const aviones = new Map(
      ((avionesRes.data ?? []) as Array<Record<string, unknown>>).map((a) => [
        a.id as string,
        {
          matricula: a.matricula as string,
          color: (a.color_calendario as string | null) ?? null,
        },
      ]),
    );
    const gastosPorVuelo = new Map<string, Array<Record<string, unknown>>>();
    // Select dinámico (con o sin `tua_incluida`): supabase-js no puede tipar
    // la fila, se declara a mano.
    for (const g of (gastosRes.data ?? []) as unknown as Array<
      Record<string, unknown>
    >) {
      const vid = g.vuelo_id as string;
      (gastosPorVuelo.get(vid) ?? gastosPorVuelo.set(vid, []).get(vid)!).push(
        g,
      );
    }
    const fmtMontoOM = (n: number) =>
      round2(n).toLocaleString('es-MX', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });
    const cobrosPorVuelo = new Map<string, Array<Record<string, unknown>>>();
    for (const c of (cobrosRes.data ?? []) as Array<Record<string, unknown>>) {
      const vid = c.vuelo_id as string;
      (cobrosPorVuelo.get(vid) ?? cobrosPorVuelo.set(vid, []).get(vid)!).push(
        c,
      );
    }
    // Etiqueta de la factura por vuelo: `etiquetasFacturaDeVuelos` (arriba).
    const facturaPorVuelo = facturasRes;

    // TC de VENTA por vuelo: la MISMA cadena que la hoja maestra (K =
    // tc_usd_mxn capturado ?? TC oficial de referencia (open.er-api / BCE)
    // del día de la cotización, vía tcOficialPorVuelos con el MISMO memo
    // por día) — un vuelo se convierte con el mismo K en ambos lados.
    // monto_total_mxn/monto_total_usd queda como ÚLTIMO respaldo (vuelos
    // viejos sin TC ni dato oficial del día).
    const tcOficial = await this.tcOficialPorVuelos(
      vuelos.map((v) => ({
        id: v.id as string,
        tc_usd_mxn: v.tc_usd_mxn,
        fecha_solicitud: v.fecha_solicitud,
        fecha_vuelo: v.fecha_vuelo,
      })),
      memoTc,
    );
    // TC promedio del periodo (fallback de gastos sueltos sin TC propio).
    const tcs: number[] = [];
    const tcDe = (v: Record<string, unknown>): number | null => {
      const totalUsd = num(v.monto_total_usd);
      const totalMxn = num(v.monto_total_mxn);
      return (
        pos(v.tc_usd_mxn) ??
        tcOficial.get(v.id as string)?.tc ??
        (totalMxn != null && totalUsd != null && totalUsd > 0
          ? totalMxn / totalUsd
          : null)
      );
    };
    for (const v of vuelos) {
      const tc = tcDe(v);
      if (tc != null) tcs.push(tc);
    }
    const tcPromedio = tcs.length
      ? tcs.reduce((a, b) => a + b, 0) / tcs.length
      : null;

    // Nombre COMPLETO del cliente, tal cual (invariante 106): columna propia
    // de la pestaña (antes solo alimentaba el legado «vt<primer nombre>»).
    const clienteDe = (v: Record<string, unknown>): string | null => {
      const cli: unknown = Array.isArray(v.cliente) ? v.cliente[0] : v.cliente;
      const nombre = (cli as { nombre?: string | null } | null)?.nombre;
      return typeof nombre === 'string' && nombre !== '' ? nombre : null;
    };
    // RUTA del vuelo (invariante 106): la MISMA concatenación de la hoja
    // maestra —origen del primer tramo activo + destinos, unidos con '-'— y,
    // sin tramos, origen-destino del vuelo (sin inventar: null si no hay).
    const escalasOmPorVuelo = new Map<string, Array<Record<string, unknown>>>();
    for (const e of (escalasOmRes.data ?? []) as Array<
      Record<string, unknown>
    >) {
      if (e.cancelada_at != null) continue;
      const vid = e.vuelo_id as string;
      (
        escalasOmPorVuelo.get(vid) ?? escalasOmPorVuelo.set(vid, []).get(vid)!
      ).push(e);
    }
    const rutaDe = (v: Record<string, unknown>): string | null => {
      const legs = escalasOmPorVuelo.get(v.id as string) ?? [];
      const codigos = legs.length
        ? [
            (legs[0].origen_iata as string | null) ?? '?',
            ...legs.map((e) => (e.destino_iata as string | null) ?? '?'),
          ]
        : [v.origen_iata, v.destino_iata].filter(
            (x): x is string => typeof x === 'string' && x !== '',
          );
      return codigos.length ? codigos.join('-') : null;
    };
    // Regla del workbook (misma que buildHoja): MXN directo; USD con su
    // tc_gasto propio o el TC promedio del periodo; sin ninguno → null (la
    // fila sale visible con la nota, jamás sumada en falso).
    const gastoMxn = (g: Record<string, unknown>, monto: number) =>
      g.moneda === 'MXN'
        ? monto
        : (pos(g.tc_gasto) ?? tcPromedio) != null
          ? monto * (pos(g.tc_gasto) ?? tcPromedio)!
          : null;

    const filas: BalanceOtroMovimientoFilaPayload[] = [];
    // T.C. con que cada fila por vuelo regresa a USD (bloque VUELATOUR): el
    // MISMO K de venta con que la fila llegó a pesos; un vuelo sin K usa el
    // T.C. promedio de esta pestaña (el de sus gastos USD sin T.C. propio).
    const tcPorFila: Array<number | null> = [];
    // Parte de VuelaTour AÚN POR COBRAR de cada fila por vuelo (bloque
    // VUELATOUR, revisión 6-oct-2026), alineada con `tcPorFila`.
    const porCobrarVtPorFila: number[] = [];
    // ¿Algún vuelo del periodo tiene pago REAL al vendedor? (invariante 31):
    // solo entonces la hoja lleva `hay_pago_vendedor_real` (las leyendas de
    // pyservices cambian solo con ella ⇒ sin pagos reales, byte-idéntico).
    let hayPagoVendedorReal = false;
    for (const v of vuelos) {
      const avion = aviones.get(v.aeronave_id as string);
      const tc = tcDe(v);
      // CLAVE «#364» (invariante 106; fuente única `claveOtrosMovimientos`):
      // ni el ID por cliente ni el legado «vtbeh364».
      const clave = claveOtrosMovimientos({
        folio: String((v.folio as number | string | null) ?? ''),
      });
      const color = avion?.color ?? null;
      const factura = facturaPorVuelo.get(v.id as string) ?? null;
      // timestamptz → DÍA Cancún (un vuelo vespertino se corría al día UTC).
      const fechaVuelo = diaCancun((v.fecha_vuelo as string) ?? null);
      const gastosV = gastosPorVuelo.get(v.id as string) ?? [];
      const snapshot = v.calculo_snapshot as {
        desglose?: { clave?: string; concepto?: string; monto_usd?: number }[];
      } | null;
      // Quién cobra la comisión del vendedor (regla A): columna del vuelo;
      // respaldo, la meta del snapshot (`nombreVendedorDeVuelo`, la MISMA
      // de la nota de COMISIONES). Etiqueta corta de la línea de ingreso y
      // de su pago apareado.
      const nombreVendedor = nombreVendedorDeVuelo(v);
      const etiquetaComision = `comisión vendedor${
        nombreVendedor ? ` (${nombreVendedor})` : ''
      }`;
      // CANCELADO (regla 28-ago tarde): SIN líneas de ingreso — lo cobrado
      // (retenido) es venta del avión en la hoja maestra, al 100 %, y nada
      // de la cotización se pagó. Solo quedan sus EGRESOS reales (TUA
      // pagado, comisión bancaria de sus cobros) como filas de solo-egreso.
      const canceladoOM = (v.estado as string | null) === 'CANCELADO';
      // Las filas de ESTE vuelo se generan línea por línea y al final se
      // colapsan en UNA (pedido del cliente 28-ago, ver abajo).
      const inicioFilasVuelo = filas.length;

      const base = {
        clave,
        // CLAVES SIN APODO (23-oct-2026, invariante 106): nombre completo,
        // consecutivo del vuelo dentro de su cliente (null sin la migración)
        // y ruta en sus columnas. Las filas sueltas (sin vuelo) no los llevan.
        cliente: clienteDe(v),
        consecutivo_cliente: consecutivosCliente.get(v.id as string) ?? null,
        avion_color: color,
        fecha_vuelo: fechaVuelo,
        ruta: rutaDe(v),
        factura,
        // Estado del vuelo (mismo universo que la maestra): pyservices pinta
        // CANCELADO en rojo. Las filas sueltas (sin vuelo) no lo llevan.
        estado: (v.estado as string | null) ?? null,
      };
      const filaVacia = {
        ...base,
        concepto_egreso: null as string | null,
        egreso_mxn: null as number | null,
        fecha_egreso: null as string | null,
        concepto_ingreso: null as string | null,
        ingreso_mxn: null as number | null,
        fecha_ingreso: null as string | null,
        remanente_mxn: null as number | null,
      };

      // ===== INGRESOS: líneas TUAS/EXTRA/PERNOCTA del desglose canónico
      // (misma regla que la hoja "Otros ingresos" del Libro Dinero) + UNA
      // fila de cierre por vuelo con el IVA de esos conceptos y el redondeo
      // (regla 28-ago): la parte de VuelaTour sale de particionIngresoVuelo
      // (la MISMA fuente única que la venta del avión de la hoja maestra),
      // así Σ venta del avión + Σ ingresos de esta pestaña == Σ total del
      // cliente, al centavo (vuelos NO cancelados). =====
      const p = particionIngresoVuelo({
        monto_total_usd: num(v.monto_total_usd),
        subtotal_vuelo_usd: num(v.subtotal_vuelo_usd),
        ajuste_final_usd: num(v.ajuste_final_usd),
        comision_vendedor_usd: num(v.comision_vendedor_usd),
        iva_usd: num(v.iva_usd),
        iva_pct: num(v.iva_pct),
        tuas_usd: num(v.tuas_usd),
        extras_total_usd: num(v.extras_total_usd),
        viaticos_pernocta_usd: num(v.viaticos_pernocta_usd),
        calculo_snapshot: v.calculo_snapshot,
      });
      // Σ USD de las líneas que SÍ se listan abajo (base del cierre).
      let sumLineasUsd = 0;
      // El egreso TUAS se adjunta SOLO a la primera línea TUAS (una línea
      // por aeropuerto: repetirlo duplicaba la columna egreso).
      let egresoTuasAsignado = false;
      let egresoPernoctaAsignado = false;
      let comisionBancoAsignada = false;

      // TUA PAGADO del vuelo (categoría TUAS + parte TUA embebida en
      // facturas de aeródromo vía trasladosEmbebidosDeGasto — FUENTE ÚNICA, misma
      // exclusión CATS_SIN_TUA_EMBEBIDO que la fila del vuelo en la hoja
      // maestra), a MXN con la regla del workbook. Regla 7 (28-ago): el TUA
      // pagado no resta en ninguna hoja por avión — ESTA pestaña es su único
      // lugar: apareado con la línea TUAS cobrada o, sin línea, como fila de
      // solo-egreso. Vale para externos igual que para la flota (regla
      // 28-ago tarde: el externo es un vuelo más).
      let tuaPagadoMxn = 0;
      let tuaPagadoHubo = false;
      let tuaSinTc = false;
      let fechaTua: string | null = null;
      // EXTENSIÓN DE HORARIO PAGADA del vuelo (1-oct-2026, caso #192): la
      // MISMA mecánica que el TUA — parte «extensión y/o antelación de
      // horario» de las facturas de aeródromo (fuente única
      // `trasladosEmbebidosDeGasto`, mismas exclusiones), a MXN con la regla
      // del workbook; apareada con la línea EXTRA de extensión cobrada o,
      // sin ella, fila de solo-egreso. Mismo vuelo, fecha del gasto.
      let extensionPagadaMxn = 0;
      let extensionPagadaHubo = false;
      let extensionSinTc = false;
      let fechaExtension: string | null = null;
      for (const g of gastosV) {
        // LA CATEGORÍA DE EMPRESA MANDA (11-sep-2026): un OTRO/FIJO con
        // vuelo ya viaja ENTERO a la hoja "otros gastos" del general
        // (`gastosEmpresaYSueltos`) — los ledger nunca separan el TUA
        // embebido. Separarlo AQUÍ como egreso lo restaría DOS veces en el
        // mismo libro y rompería la identidad "el TUA pagado de un vuelo es
        // el MISMO número en ambas hojas" (la fila de la maestra ya salta
        // estas categorías antes de llegar a `separarPartes`). Lo mismo para
        // la extensión de horario (las de Roman Zúñiga capturadas como OTRO
        // se quedan en «otros gastos»).
        if (CAT_EMPRESA.has((g.categoria as string | null) ?? '')) continue;
        // FUENTE ÚNICA de las «tuas pagadas» (13-oct-2026, invariante 66):
        // TUAS = el gasto entero; el resto = la embebida con la TUA de la
        // oficina (`trasladosPagadosDeGasto`; prohibido volver a escribir el
        // ternario TUAS / embebida).
        const traslados = trasladosPagadosDeGasto({
          vuelo_id: (g.vuelo_id as string | null) ?? null,
          categoria: (g.categoria as string | null) ?? null,
          monto: g.monto as string | number | null,
          propina: g.propina as string | number | null,
          valor_ia_extraido: g.valor_ia_extraido,
          es_reparto_parcial: g.es_reparto_parcial === true,
          notas: (g.notas as string | null) ?? null,
          tua_incluida:
            (g.tua_incluida as string | number | null | undefined) ?? null,
        });
        if (traslados.tua > 0) {
          const parteMxn = gastoMxn(g, traslados.tua);
          if (parteMxn == null) {
            // USD sin ningún TC: rastro en la fila, jamás sumado en falso.
            tuaSinTc = true;
          } else if (parteMxn > 0) {
            tuaPagadoMxn += parteMxn;
            tuaPagadoHubo = true;
            fechaTua ??= (g.fecha_gasto as string) ?? null;
          }
        }
        if (traslados.extension > 0) {
          const parteMxn = gastoMxn(g, traslados.extension);
          if (parteMxn == null) {
            extensionSinTc = true;
          } else if (parteMxn > 0) {
            extensionPagadaMxn += parteMxn;
            extensionPagadaHubo = true;
            fechaExtension ??= (g.fecha_gasto as string) ?? null;
          }
        }
      }
      const conceptoTuasPagadas = `tuas pagadas${
        tuaSinTc
          ? tuaPagadoHubo
            ? ' (parcial: USD sin TC)'
            : ' (USD sin TC)'
          : ''
      }`;
      const conceptoExtensionPagada = `${CONCEPTO_EXTENSION_PAGADA}${
        extensionSinTc
          ? extensionPagadaHubo
            ? ' (parcial: USD sin TC)'
            : ' (USD sin TC)'
          : ''
      }`;
      let egresoExtensionAsignado = false;

      // Comisión bancaria de los cobros del vuelo, a MXN (MXN directo; USD
      // con su TC propio o el de venta; sin TC no se suma en falso).
      let comisionBancoMxn = 0;
      let comisionSinTc = false;
      let fechaComision: string | null = null;
      for (const c of cobrosPorVuelo.get(v.id as string) ?? []) {
        const monto = num(c.comision_banco_monto);
        if (monto == null || monto <= 0) continue;
        const tcc = pos(c.tc_usd_mxn) ?? tc;
        const mxn =
          c.moneda === 'MXN' ? monto : tcc != null ? monto * tcc : null;
        if (mxn == null) {
          // Cobro USD sin ningún TC: la comisión no se convierte — se deja
          // RASTRO (nota en la fila) en vez de desaparecer en silencio.
          comisionSinTc = true;
          continue;
        }
        comisionBancoMxn += mxn;
        // timestamptz → DÍA Cancún.
        fechaComision ??= diaCancun((c.fecha_cobro as string) ?? null);
      }
      // COMISIONES A CARGO DEL AVIÓN (6-oct-2026, API 0.0.65): si los libros
      // del general ya cargaron a sus aviones una parte de la comisión
      // bancaria de este vuelo, el egreso de VuelaTour es SOLO el resto
      // (comisión − partes de los aviones; $0 ⇒ no se pinta). Sin partes,
      // el número de siempre.
      const partesAvion = comisionesAvion?.porVuelo.get(v.id as string) ?? null;
      const bancoAvionesMxn =
        partesAvion != null
          ? round2(partesAvion.reduce((a, x) => a + x.banco_mxn, 0))
          : 0;
      const comisionBancoEgresoMxn =
        partesAvion != null && bancoAvionesMxn !== 0
          ? Math.max(0, round2(round2(comisionBancoMxn) - bancoAvionesMxn))
          : comisionBancoMxn;
      const sufijoParteVT =
        partesAvion != null && bancoAvionesMxn !== 0
          ? SUFIJO_COMISION_BANCO_PARTE_VUELATOUR
          : '';
      // ¿Queda egreso de comisión bancaria para VuelaTour? Sin partes de los
      // aviones, la condición de siempre (> 0), byte a byte.
      const hayEgresoBanco =
        partesAvion != null && bancoAvionesMxn !== 0
          ? comisionBancoEgresoMxn >= 0.005
          : comisionBancoMxn > 0;
      // PAGOS «Comisión del vendedor (avión)» que ya cargan los aviones
      // (13-oct-2026, API 0.0.74, invariante 61): las partes de las filas de
      // los libros TAL CUAL, solo las de los aviones que los ABSORBIERON
      // (señal `vendedor_absorbido`, nunca `vendedor_mxn > 0`). AQUÍ NUNCA SE
      // RECALCULA EL UNIVERSO: decide la fila del libro. Con ellas esos pagos
      // salen con egreso $0.00 «· a cargo del avión …» y la «(VuelaTour)»
      // egresa en la misma fila; sin ellas (vuelo no COMPLETADO, CANCELADO
      // sin cobros, sin avión de la flota, llamada directa) VuelaTour paga
      // todo con las ramas de siempre (y el concepto dice por qué la
      // «(avión)» no la carga nadie). Gramática ÚNICA
      // `egresoPagoVendedorDeVuelo`. SIN pago capturado ninguna rama pone
      // egreso (invariante 58).
      const partesVendedorAvion: ComisionVendedorDeAvion[] = (partesAvion ?? [])
        .filter((x) => x.vendedor_absorbido)
        .map((x) => ({
          matricula: x.matricula,
          vendedor_mxn: x.vendedor_mxn,
          absorbido: true,
        }));

      // Líneas de VuelaTour del desglose con su IVA YA SUMADO (pedido del
      // cliente 28-ago tarde: "TUA MHL = $500" y se entiende, sin renglón
      // aparte de IVA). El IVA de VuelaTour (p.iva_vuelatour_usd) se
      // reparte proporcional entre las líneas GRAVADAS (TUAS y extras sin
      // "(sin IVA)"; la pernocta no grava) y los centavos de redondeo se
      // absorben en la última línea: Σ líneas == p.vuelatour_usd exacto.
      const desgloseVT: {
        clave?: string;
        concepto?: string;
        monto_usd?: number;
      }[] = canceladoOM ? [] : (snapshot?.desglose ?? []);
      // Regla A (28-ago tarde): la COMISIÓN DEL VENDEDOR es una línea más
      // del ingreso de VuelaTour ("como un extra"): gravada (su IVA se
      // pliega igual que TUAS/extras) y apareada abajo con su PAGO.
      const lineasVT = desgloseVT
        .filter((l) =>
          /^(TUAS|EXTRA|PERNOCTA|COMISION_VENDEDOR)/.test(
            String(l.clave ?? ''),
          ),
        )
        .map((l) => ({
          clave: String(l.clave ?? ''),
          concepto: String(l.concepto ?? l.clave ?? ''),
          montoUsd: num(l.monto_usd) ?? 0,
        }))
        .filter((l) => l.montoUsd !== 0);
      const gravada = (l: { clave: string; concepto: string }) =>
        l.clave === 'TUAS' ||
        l.clave === 'COMISION_VENDEDOR' ||
        (l.clave === 'EXTRA' && !/\(sin IVA\)\s*$/i.test(l.concepto));
      const esComision = (l: { clave: string }) =>
        l.clave === 'COMISION_VENDEDOR';
      // PAGO AL VENDEDOR — fuente única `pagoVendedorUsd` (comisión + su
      // IVA cuando la cotización grava; verificación 28-ago: aquí y en el
      // Libro Dinero se provisionaba comisión + IVA prorrateado, mientras
      // el reporte por vuelo restaba solo la comisión — dos definiciones).
      // La línea COMISION_VENDEDOR se lista con ESE total (no con un
      // prorrateo del IVA de VuelaTour que podía diferir un centavo): contra
      // él se compara el pago real («faltan/excede»; hasta el 0.0.72 la
      // provisión apareada tomaba el mismo número y el par cerraba en 0).
      // Con partición inconsistente no hay partición que aparear (líneas
      // crudas, sin IVA; la fila de cierre las neutraliza).
      const pagoVendedor = p.inconsistente ? 0 : pagoVendedorUsd(p);
      const ivaComision = p.inconsistente ? 0 : ivaComisionVendedorUsd(p);
      const comisionLineasUsd = round2(
        lineasVT.filter(esComision).reduce((a, l) => a + l.montoUsd, 0),
      );
      // IVA de VuelaTour que queda para TUAS/extras gravados (el de la
      // comisión ya viaja dentro de pagoVendedor).
      const baseGravada = round2(
        lineasVT
          .filter((l) => gravada(l) && !esComision(l))
          .reduce((a, l) => a + l.montoUsd, 0),
      );
      const ivaVT = p.inconsistente
        ? 0
        : round2(p.iva_vuelatour_usd - ivaComision);
      const lineasConIva = lineasVT.map((l) => ({
        ...l,
        totalUsd: esComision(l)
          ? // Normalmente UNA línea (motor v1.3): lleva pagoVendedor entero;
            // con varias, proporcional a su monto.
            p.inconsistente || comisionLineasUsd <= 0
            ? l.montoUsd
            : round2((pagoVendedor * l.montoUsd) / comisionLineasUsd)
          : round2(
              l.montoUsd +
                (gravada(l) && baseGravada > 0
                  ? round2((ivaVT * l.montoUsd) / baseGravada)
                  : 0),
            ),
      }));
      // Sin desglose canónico (fuente 'columnas'): la comisión del vendedor
      // se lista igual desde p.comision_vendedor_usd (> 0) con el MISMO
      // helper (pagoVendedorUsd: comisión + su IVA solo si la cotización
      // grava, topado en la parte de VuelaTour). El resto (TUAS/extras/
      // pernocta + IVA) sigue en la fila de cierre de abajo (que se calcula
      // por diferencia: Σ líneas + cierre == p.vuelatour_usd exacto).
      if (
        !canceladoOM &&
        !p.inconsistente &&
        p.fuente === 'columnas' &&
        p.comision_vendedor_usd > 0
      ) {
        lineasConIva.push({
          clave: 'COMISION_VENDEDOR',
          concepto: 'Comisión del vendedor',
          montoUsd: p.comision_vendedor_usd,
          totalUsd: pagoVendedor,
        });
      }
      if (
        lineasConIva.length > 0 &&
        !p.inconsistente &&
        p.fuente === 'desglose'
      ) {
        // El residuo (centavos del prorrateo del IVA) lo absorbe la ÚLTIMA
        // línea que NO sea la comisión del vendedor — así esa línea queda
        // EXACTAMENTE en pagoVendedorUsd (lo cobrado contra lo que se compara
        // el pago real). Si la comisión es la única línea, la absorbe ella.
        const receptor =
          [...lineasConIva].reverse().find((l) => !esComision(l)) ??
          lineasConIva[lineasConIva.length - 1];
        const residuo = round2(
          p.vuelatour_usd - lineasConIva.reduce((a, l) => a + l.totalUsd, 0),
        );
        if (Math.abs(residuo) >= 0.005)
          receptor.totalUsd = round2(receptor.totalUsd + residuo);
      }
      // PAGO REAL AL VENDEDOR (invariante 31, 28-sep-2026; DOS categorías
      // desde el 13-oct-2026, invariante 61): gastos del vuelo convertidos
      // con el `gastoMxn` de ESTA pestaña (la misma regla del workbook que
      // las TUAS pagadas), por lado: «(VuelaTour)», «(avión)» y los dos
      // juntos. Con n = 0 la línea de comisión NO lleva egreso (12-oct-2026,
      // API 0.0.73, invariante 58; hasta el 0.0.72 llevaba la PROVISIÓN).
      const gastoMxnPagoVendedor = (g: GastoPagoVendedorRow): number | null =>
        gastoMxn(g as unknown as Record<string, unknown>, num(g.monto) ?? 0);
      const gastosPagoVendedor = gastosV as unknown as GastoPagoVendedorRow[];
      const pagosVt = pagosVendedorDeVuelo(
        gastosPagoVendedor,
        gastoMxnPagoVendedor,
        'VUELATOUR',
      );
      const pagosAv = pagosVendedorDeVuelo(
        gastosPagoVendedor,
        gastoMxnPagoVendedor,
        'AVION',
      );
      const pagosTodos = pagosVendedorDeVuelo(
        gastosPagoVendedor,
        gastoMxnPagoVendedor,
        'AMBOS',
      );
      if (pagosTodos.n > 0) hayPagoVendedorReal = true;
      // Por qué la «(avión)» no la carga nadie (solo se usa si ningún avión
      // la absorbió): sin avión de la flota ⇒ cancelado ⇒ no completado.
      const motivoSinCargo = motivoPagoVendedorAvionSinCargo({
        estado: (v.estado as string | null) ?? null,
        tieneAvion: v.aeronave_id != null,
      });
      // Σ ingreso MXN de las líneas de comisión (normalmente una), con el
      // MISMO redondeo por línea que el ingreso de la fila.
      const comisionesLinea = lineasConIva.filter(esComision);
      const lineaComisionMxn =
        tc != null && comisionesLinea.length > 0
          ? round2(
              comisionesLinea.reduce((a, l) => a + round2(l.totalUsd * tc), 0),
            )
          : null;
      let egresoPagoVendedorAsignado = false;
      const etiquetaCorta = (l: {
        clave: string;
        concepto: string;
      }): string => {
        if (l.clave === 'TUAS') {
          const m = /^TUA\s+([A-Za-z]{3})/i.exec(l.concepto);
          return m ? `TUA ${m[1].toUpperCase()}` : 'TUA';
        }
        if (l.clave === 'PERNOCTA') return 'viáticos pernocta';
        if (l.clave === 'COMISION_VENDEDOR') return etiquetaComision;
        return l.concepto
          .replace(/\s*\(sin IVA\)\s*$/i, '')
          .split(' · ')[0]
          .trim();
      };
      for (const linea of lineasConIva) {
        const claveLinea = linea.clave;
        const montoUsd = linea.totalUsd;
        sumLineasUsd += montoUsd;
        const ingresoMxn = tc != null ? r2(montoUsd * tc) : null;
        let egresoMxn: number | null = null;
        let conceptoEgreso: string | null = null;
        let fechaEgreso: string | null = null;
        // TUA cobrado ↔ TUA pagado (pre-calculado arriba).
        if (
          claveLinea === 'TUAS' &&
          !egresoTuasAsignado &&
          (tuaPagadoHubo || tuaSinTc)
        ) {
          egresoMxn = tuaPagadoHubo ? r2(tuaPagadoMxn) : null;
          conceptoEgreso = conceptoTuasPagadas;
          fechaEgreso = fechaTua;
          egresoTuasAsignado = true;
        } else if (claveLinea === 'PERNOCTA' && !egresoPernoctaAsignado) {
          // Viáticos de pernocta cobrados ↔ hoteles pagados del vuelo
          // (apareo estructural: la categoría HOTEL es el costo real).
          let suma = 0;
          let hubo = false;
          for (const g of gastosV) {
            if (g.categoria !== 'HOTEL') continue;
            const mxn = gastoMxn(g, num(g.monto) ?? 0);
            if (mxn == null || mxn <= 0) continue;
            suma += mxn;
            hubo = true;
            fechaEgreso ??= (g.fecha_gasto as string) ?? null;
          }
          if (hubo) {
            // REFERENCIA, no egreso: el hotel YA resta en la columna PILOTO
            // del avión en la hoja maestra — sumarlo aquí también duplicaba
            // el costo en la narrativa. Decisión pendiente del cliente: si
            // el hotel debe SALIR del avión, este egreso se vuelve real y la
            // columna PILOTO lo suelta (una sola regla, nunca las dos).
            egresoMxn = null;
            conceptoEgreso = `hotel pagado $${round2(suma).toLocaleString(
              'es-MX',
              { minimumFractionDigits: 2, maximumFractionDigits: 2 },
            )} — ya resta en PILOTO del avión (referencia, no suma)`;
            egresoPernoctaAsignado = true;
          }
        } else if (
          claveLinea === 'EXTRA' &&
          esExtension(linea.concepto) &&
          !egresoExtensionAsignado &&
          (extensionPagadaHubo || extensionSinTc)
        ) {
          // Extensión de servicios cobrada ↔ extensión de horario pagada
          // (1-oct-2026, misma mecánica que TUA cobrado ↔ TUA pagado; solo
          // la PRIMERA línea de extensión lleva el egreso).
          egresoMxn = extensionPagadaHubo ? r2(extensionPagadaMxn) : null;
          conceptoEgreso = conceptoExtensionPagada;
          fechaEgreso = fechaExtension;
          egresoExtensionAsignado = true;
        } else if (
          claveLinea === 'EXTRA' &&
          String(linea.concepto ?? '').startsWith('Comisión BillPocket') &&
          !comisionBancoAsignada &&
          hayEgresoBanco
        ) {
          // La comisión cobrada al cliente (línea BillPocket) contra lo que
          // el banco realmente descontó de los cobros (desde la vigencia de
          // las comisiones a cargo del avión, solo la parte de VuelaTour).
          egresoMxn = r2(comisionBancoEgresoMxn);
          conceptoEgreso = `comisión del banco${sufijoParteVT}${
            comisionSinTc ? ' (parcial: cobro USD sin TC)' : ''
          }`;
          fechaEgreso = fechaComision;
          comisionBancoAsignada = true;
        } else if (claveLinea === 'COMISION_VENDEDOR' && !p.inconsistente) {
          // PAGO al vendedor (regla A, 28-ago tarde; invariante 31 desde el
          // 28-sep-2026; invariante 58 desde el 12-oct-2026; invariante 61
          // —dos categorías— desde el 13-oct-2026). SOLO cuando existe la
          // línea de ingreso de comisión y la partición es consistente (con
          // partición inconsistente no hay ingreso real que aparear: la fila
          // de cierre neutraliza las líneas y el pago real, si lo hay, sale
          // abajo como solo-egreso). En la PRIMERA línea de comisión (una
          // 2.ª línea, rara, va sin egreso).
          // SIN PAGO CAPTURADO (de ninguna de las dos) ⇒ SIN EGRESO
          // (12-oct-2026, API 0.0.73, invariante 58). Pedido del cliente:
          // «los gastos que todavía no se hacen no deben aparecer». La línea
          // conserva su INGRESO (lo cobrado al cliente es dinero real) y no
          // lleva concepto, monto ni fecha de egreso: el remanente de la
          // fila es el ingreso.
          // CON PAGOS ⇒ gramática ÚNICA `egresoPagoVendedorDeVuelo`: la
          // «(avión)» que carga un avión egresa $0.00 «· a cargo del avión
          // …» (ya restó en su columna COMISIONES); la «(VuelaTour)» —y la
          // «(avión)» que ningún avión carga, con su motivo— egresa de
          // verdad; «faltan/excede» vs lo cobrado con el total pagado. El
          // ingreso cobrado se queda UNA vez: nunca dos veces. Prefijo
          // "pago comisión vendedor" a propósito en TODOS los conceptos: el
          // clasificador de la nota (colapsarFilasDeVuelo) reserva
          // "comisión…" a secas para la comisión BANCARIA.
          if (pagosTodos.n > 0 && !egresoPagoVendedorAsignado) {
            const f = egresoPagoVendedorDeVuelo({
              etiquetaComision,
              pagosVuelatour: pagosVt,
              pagosAvion: pagosAv,
              pagosTodos,
              lineaMxn: lineaComisionMxn,
              aviones: partesVendedorAvion,
              motivoSinCargo,
              fechaVuelo,
            });
            if (f != null) {
              egresoMxn = f.egresoMxn;
              conceptoEgreso = f.concepto;
              fechaEgreso = f.fecha;
              egresoPagoVendedorAsignado = true;
            }
          }
        }
        filas.push({
          ...filaVacia,
          concepto_egreso: conceptoEgreso,
          egreso_mxn: egresoMxn,
          fecha_egreso: fechaEgreso,
          concepto_ingreso: `${etiquetaCorta(linea)}${
            ingresoMxn == null ? ' (USD sin TC de venta)' : ''
          }`,
          ingreso_mxn: ingresoMxn,
          fecha_ingreso: fechaVuelo,
          // Coherencia de columnas: Σremanente == Σingreso − Σegreso aunque
          // un lado falte (el egreso pagado es real y resta igual).
          remanente_mxn:
            ingresoMxn != null || egresoMxn != null
              ? r2((ingresoMxn ?? 0) - (egresoMxn ?? 0))
              : null,
        });
      }

      // Cierre del ingreso de VuelaTour: con desglose v1.3 el IVA y el
      // redondeo YA van dentro de cada línea (arriba), así que este residuo
      // es 0 y no sale fila. Solo queda para los casos sin líneas: UNA fila
      // por vuelo, solo si mueve ≥ 1 centavo. Si el desglose no cuadró (p.inconsistente) la
      // venta del avión lleva el total COMPLETO y esta fila NEUTRALIZA las
      // líneas de arriba (el cuadre se conserva; el balance lo grita). Sin
      // snapshot v1.3 (fuente 'columnas') no hay líneas que listar: esta
      // fila lleva TODO el ingreso de VuelaTour y lo dice en el concepto.
      // CANCELADO: sin ingreso alguno (residuo 0).
      const residuoUsd = canceladoOM
        ? 0
        : round2(p.vuelatour_usd - sumLineasUsd);
      const residuoMxn = tc != null ? r2(residuoUsd * tc) : null;
      if (
        residuoMxn != null
          ? Math.abs(residuoMxn) >= 0.01
          : Math.abs(residuoUsd) >= 0.01
      ) {
        const sinTcVenta = residuoMxn == null ? ' (USD sin TC de venta)' : '';
        filas.push({
          ...filaVacia,
          concepto_ingreso: p.inconsistente
            ? 'ajuste: desglose de la cotización inconsistente (la venta del avión lleva el total completo)'
            : p.fuente === 'columnas'
              ? `tuas/extras/pernocta cobrados + iva (sin desglose canónico: estimado con columnas)${sinTcVenta}`
              : `iva y redondeo de tuas/extras${sinTcVenta}`,
          ingreso_mxn: residuoMxn,
          fecha_ingreso: fechaVuelo,
          remanente_mxn: residuoMxn,
        });
      }

      // TUA pagado SIN línea TUAS cobrada en el desglose (vuelo cotizado sin
      // TUAS, TUA que apareció en la factura del aeródromo…): fila de
      // solo-egreso — el pago existe aunque no se haya trasladado al
      // cliente (patrón de la comisión bancaria sin línea BillPocket).
      if ((tuaPagadoHubo || tuaSinTc) && !egresoTuasAsignado) {
        const egreso = tuaPagadoHubo ? r2(tuaPagadoMxn) : null;
        filas.push({
          ...filaVacia,
          concepto_egreso: conceptoTuasPagadas,
          egreso_mxn: egreso,
          fecha_egreso: fechaTua,
          remanente_mxn: egreso != null ? r2(-egreso) : null,
        });
      }

      // EXTENSIÓN DE HORARIO pagada SIN línea de extensión cobrada (vuelo
      // cotizado sin el extra, CANCELADO, extensión que apareció en la
      // factura del aeródromo — #190, #314): fila de solo-egreso, igual que
      // el TUA sin línea TUAS. El pago existe y no se esconde.
      if ((extensionPagadaHubo || extensionSinTc) && !egresoExtensionAsignado) {
        const egreso = extensionPagadaHubo ? r2(extensionPagadaMxn) : null;
        filas.push({
          ...filaVacia,
          concepto_egreso: conceptoExtensionPagada,
          egreso_mxn: egreso,
          fecha_egreso: fechaExtension,
          remanente_mxn: egreso != null ? r2(-egreso) : null,
        });
      }

      // Banco que descontó comisión SIN línea BillPocket que la cubra
      // (transferencia HSBC, links): fila de solo-egreso — el costo existe
      // aunque no se haya cobrado al cliente.
      if ((hayEgresoBanco || comisionSinTc) && !comisionBancoAsignada) {
        const egreso = hayEgresoBanco ? r2(comisionBancoEgresoMxn) : null;
        filas.push({
          ...filaVacia,
          concepto_egreso: `comisión bancaria${sufijoParteVT}${
            comisionSinTc
              ? hayEgresoBanco
                ? ' (parcial: cobro USD sin TC)'
                : ' (USD sin TC)'
              : ''
          }`,
          egreso_mxn: egreso,
          fecha_egreso: fechaComision,
          remanente_mxn: egreso != null ? r2(-egreso) : null,
        });
      }

      // PAGO REAL al vendedor SIN línea de comisión que lo aparee (vuelo sin
      // comisión cotizada, CANCELADO o desglose inconsistente — invariante
      // 31): fila de solo-egreso con el motivo de `motivoSinLineaComision`
      // (MISMA regla que el Libro Dinero) y la gramática ÚNICA
      // `egresoPagoVendedorDeVuelo` (invariante 61). Si un avión ya cargó la
      // «(avión)» (p. ej. un CANCELADO con cobros retenidos, o un vuelo sin
      // comisión cotizada), la fila es INFORMATIVA: egreso $0.00 y remanente
      // 0 «· a cargo del avión …» (sustituye a la guarda del log de la D3);
      // con «(VuelaTour)» egresa solo esa parte. Es un AVISO: el pago existe
      // y no se esconde. Remanente nunca −0.
      if (pagosTodos.n > 0 && !egresoPagoVendedorAsignado) {
        const f = egresoPagoVendedorDeVuelo({
          etiquetaComision,
          pagosVuelatour: pagosVt,
          pagosAvion: pagosAv,
          pagosTodos,
          lineaMxn: null,
          sinLinea: motivoSinLineaComision({
            cancelado: canceladoOM,
            inconsistente: p.inconsistente,
            comisionVendedorUsd: p.comision_vendedor_usd,
          }),
          aviones: partesVendedorAvion,
          motivoSinCargo,
          fechaVuelo,
        });
        if (f != null) {
          filas.push({
            ...filaVacia,
            concepto_egreso: f.concepto,
            egreso_mxn: f.egresoMxn,
            fecha_egreso: f.fecha,
            remanente_mxn:
              f.egresoMxn == null
                ? null
                : f.egresoMxn === 0
                  ? 0
                  : r2(-f.egresoMxn),
          });
        }
      }

      // «OTROS MOVIMIENTOS (VUELATOUR)» DEL VUELO (23-oct-2026, API 0.0.106,
      // invariante 107; pedido del cliente: «Falta la opción de agregar un
      // gasto a la hoja de "otros movimientos" en el balance general»): cada
      // gasto de la categoría ligado a este vuelo es UNA línea de SOLO-egreso
      // del bloque del vuelo — concepto = lo que escribió la oficina (o la
      // etiqueta), fecha = la del gasto, pesos con la MISMA regla que las
      // «tuas pagadas» (`gastoMxn`: MXN directo; USD × tc_gasto o el T.C.
      // promedio de la pestaña; sin ninguno, visible con «(USD sin TC)» y
      // sin sumar). Suma al EGRESO del vuelo (remanente = ingreso − egreso) y
      // entra al bloque VUELATOUR como la TUA; nada por avión (la fila del
      // vuelo lo salta por `CAT_FUERA_DEL_AVION`). Orden determinista (fecha,
      // id); un CANCELADO también lo lista (es un egreso real).
      for (const g of ordenarOtrosMovimientos(
        gastosV.filter((x) => esOtroMovimiento(x)),
      )) {
        const mxnOM = gastoMxn(g, num(g.monto) ?? 0);
        const egresoOM = r2(mxnOM);
        filas.push({
          ...filaVacia,
          concepto_egreso: conceptoOtroMovimiento(g, { sinTc: mxnOM == null }),
          egreso_mxn: egresoOM,
          fecha_egreso: (g.fecha_gasto as string | null) ?? null,
          remanente_mxn: egresoOM != null ? r2(-egresoOM) : null,
        });
      }

      // (La línea de INGRESO «comisión del vendedor a cargo del avión …» del
      // 0.0.65 ya NO existe — 7-oct-2026, API 0.0.66: con el ingreso
      // cobrado se leía la comisión DOS veces. Desde el 0.0.74 el pago REAL
      // que cargan los aviones sale en el egreso de la línea de comisión,
      // arriba, con $0.00 «a cargo del avión …».)

      // SOBRECOBRO (regla del cliente 28-ago-2026): lo cobrado por encima de
      // la cotización no es del avión (cobradoParteAvion lo topa) — es
      // ingreso de VuelaTour y sale aquí como los extras. Misma fuente que
      // el reparto (cobrosEnUsd + partición). CANCELADO: no aplica — TODO lo
      // cobrado es venta del avión (no hay "por encima de la cotización").
      if (!canceladoOM) {
        const vCobrosOM = (cobrosPorVuelo.get(v.id as string) ?? []) as Array<{
          monto: string | number | null;
          moneda: string | null;
          tc_usd_mxn: string | number | null;
          fecha_cobro: string | null;
        }>;
        if (vCobrosOM.length > 0 && p.total_usd > 0) {
          const cobradoUsd = cobrosEnUsd(
            vCobrosOM.map((c) => ({
              monto: c.monto,
              moneda: c.moneda,
              tc_usd_mxn: c.tc_usd_mxn,
            })),
            tc ?? undefined,
            pos(v.tc_usd_mxn),
          ).total_usd;
          const exceso = sobrecobroUsd(cobradoUsd, p);
          if (exceso >= 0.01) {
            const ingreso = tc != null ? r2(exceso * tc) : null;
            const ultimo = vCobrosOM[vCobrosOM.length - 1];
            filas.push({
              ...filaVacia,
              concepto_ingreso: `sobrecobro (cobrado $${fmtMontoOM(exceso)} USD por encima de la cotización)${
                ingreso == null ? ' (USD sin TC de venta)' : ''
              }`,
              ingreso_mxn: ingreso,
              fecha_ingreso: diaCancun(ultimo?.fecha_cobro ?? null),
              remanente_mxn: ingreso,
            });
          }
        }
      }

      // (Los vuelos EXTERNOS ya no tienen bloque propio aquí — regla 28-ago
      // tarde: su venta, el costo del operador y sus gastos viven en la hoja
      // maestra, en el libro EXTERNOS del general o en el del avión de
      // referencia; en esta pestaña solo sus TUAs/extras/pernocta, el
      // sobrecobro y la comisión bancaria, como en cualquier vuelo.)

      // ===== UNA FILA POR VUELO (pedido del cliente, tarde del 28-ago):
      // los ingresos del vuelo van SUMADOS en una celda y los egresos en
      // otra, con el desglose línea por línea en la NOTA de cada celda
      // (pyservices la pinta como comentario de Excel). Ahorra espacio y se
      // lee mejor; el dinero es el mismo: Σ de las líneas que ya se
      // calcularon arriba. Un concepto sin TC no se suma en falso: la celda
      // lleva "(parcial: USD sin TC)" y la nota lo muestra sin monto.
      const filasVuelo = filas.splice(inicioFilasVuelo);
      if (filasVuelo.length > 1) {
        filas.push(this.colapsarFilasDeVuelo(filasVuelo, fmtMontoOM));
      } else if (filasVuelo.length === 1) {
        filas.push(filasVuelo[0]);
      }
      if (filasVuelo.length > 0) {
        tcPorFila.push(tc ?? tcPromedio);
        // Parte de VuelaTour AÚN POR COBRAR (revisión 6-oct-2026): el
        // ingreso de esta pestaña es lo COTIZADO (todos los estados no
        // cancelados); el bloque VUELATOUR lo dice con este monto. MISMA
        // lectura que el por cobrar del avión — `cobrosEnUsd` con el K del
        // vuelo y `cobradoParteVuelatour` (el complemento de
        // `cobradoParteAvion`) — y la tolerancia de redondeo de
        // `pendienteCobro` (≤ 1 USD no es deuda). Solo se calcula para el
        // general (`tcFilas`): la pestaña no cambia.
        let porCobrarVt = 0;
        if (
          tcFilas &&
          !canceladoOM &&
          !p.inconsistente &&
          p.vuelatour_usd > 0
        ) {
          const cobradoUsd = cobrosEnUsd(
            (
              (cobrosPorVuelo.get(v.id as string) ?? []) as Array<{
                monto: string | number | null;
                moneda: string | null;
                tc_usd_mxn: string | number | null;
              }>
            ).map((c) => ({
              monto: c.monto,
              moneda: c.moneda,
              tc_usd_mxn: c.tc_usd_mxn,
            })),
            tc ?? undefined,
            pos(v.tc_usd_mxn),
          ).total_usd;
          if (pendienteCobro(p.total_usd, cobradoUsd) > 0) {
            porCobrarVt = Math.max(
              0,
              round2(p.vuelatour_usd - cobradoParteVuelatour(cobradoUsd, p)),
            );
          }
        }
        porCobrarVtPorFila.push(porCobrarVt);
      }
    }

    // ===== Filas SUELTAS: dinero sin avión y sin vuelo (hoy invisible en
    // este Excel; el grito de pendientes se conserva). Sin TC propio se usa
    // el promedio del periodo; sin ninguno, la fila sale con egreso vacío y
    // la nota (USD sin TC) — visible, jamás sumada en falso. =====
    const sueltas: BalanceOtroMovimientoFilaPayload[] = [];
    // T.C. de regreso a USD de cada suelta (bloque VUELATOUR), alineado con
    // `sueltas`: la que llegó a pesos con un T.C. (gasto USD, ingreso USD)
    // regresa con ESE; la nativa en pesos, con el T.C. oficial de SU día
    // (respaldo: el promedio de la pestaña).
    const tcSueltas: Array<{ tc: number | null } | { dia: string | null }> = [];
    const tcDeGastoSuelto = (
      g: Record<string, unknown>,
    ): { tc: number | null } | { dia: string | null } =>
      g.moneda === 'MXN'
        ? { dia: (g.fecha_gasto as string | null) ?? null }
        : { tc: pos(g.tc_gasto) ?? tcPromedio };
    const sueltaDe = (
      g: Record<string, unknown>,
      clave: string,
    ): BalanceOtroMovimientoFilaPayload => {
      const monto = num(g.monto) ?? 0;
      const mxn = gastoMxn(g, monto);
      const sinTc = mxn == null;
      const prov = Array.isArray(g.proveedor) ? g.proveedor[0] : g.proveedor;
      const proveedor = (prov as { nombre?: string } | null)?.nombre ?? null;
      return {
        clave,
        avion_color: null,
        fecha_vuelo: null,
        concepto_egreso: `${etiquetaCategoriaGasto(g.categoria as string | null) || clave}${
          proveedor
            ? ` · ${proveedor}`
            : g.lugar
              ? ` · ${g.lugar as string}`
              : ''
        }${sinTc ? ' (USD sin TC)' : ''}`,
        egreso_mxn: r2(mxn),
        fecha_egreso: (g.fecha_gasto as string) ?? null,
        concepto_ingreso: null,
        ingreso_mxn: null,
        fecha_ingreso: null,
        remanente_mxn: mxn != null ? r2(-mxn) : null,
        factura: null,
      };
    };
    // Gastos de EMPRESA (29-ago): ya no salen aquí — viven en la hoja
    // "otros gastos" del general (gastosEmpresaYSueltos, misma
    // lectura; antes "gastos VuelaTour"). Aquí solo quedan los TUAS sin
    // vuelo sin avión (regla 7: su
    // único lugar) y el "gas sin avión" de abajo.
    for (const g of empresaYSueltos.tuasSueltos) {
      const gr = g as unknown as Record<string, unknown>;
      sueltas.push(sueltaDe(gr, 'tuas sin vuelo'));
      tcSueltas.push(tcDeGastoSuelto(gr));
    }
    for (const g of (gasRes.data ?? []) as Array<Record<string, unknown>>) {
      // GAS de un vuelo EXTERNO sin avión: hoja "combustible" del libro
      // EXTERNOS (no es "gas sin avión" — se contaría dos veces).
      if (esVueloExternoSinAvion(vueloEmbebido(g))) continue;
      // GAS sin avión SELLADO pero con tramo/vuelo que resuelve avión
      // (`avionDelGasto`): vive en la hoja "combustible" de ese avión —
      // aquí se contaría dos veces (el aviso de pendientes lo sigue
      // señalando para que se selle la aeronave).
      if (avionDeGastoEmbebido(g) != null) continue;
      sueltas.push(sueltaDe(g, 'gas sin avión'));
      tcSueltas.push(tcDeGastoSuelto(g));
    }
    // TUAS sin vuelo CON avión (regla 7, 28-ago): el libro del avión solo
    // los avisa (no restan en ninguna hoja) — aquí es su único lugar, con la
    // matrícula en el concepto y el color del avión.
    for (const g of (tuasSinVueloRes.data ?? []) as Array<
      Record<string, unknown>
    >) {
      const av = aviones.get(g.aeronave_id as string);
      const base = sueltaDe(g, 'tuas sin vuelo');
      sueltas.push({
        ...base,
        avion_color: av?.color ?? null,
        concepto_egreso: `${av?.matricula ?? 'avión ¿?'} · ${
          base.concepto_egreso ?? 'tuas'
        }`,
      });
      tcSueltas.push(tcDeGastoSuelto(g));
    }
    // «OTROS MOVIMIENTOS (VUELATOUR)» SIN VUELO (23-oct-2026, invariante
    // 107): una fila suelta por gasto, con la gramática única del concepto
    // (lo que escribió la oficina) y la MISMA regla de pesos y de T.C. de las
    // sueltas (`sueltaDe` / `tcDeGastoSuelto`). Primero los sin avión (de la
    // lectura compartida con «otros gastos»: `otrosMovimientosSueltos`),
    // después los que traen avión sellado (lectura propia, como los TUAS: el
    // avión solo informa y va delante en el concepto). Orden (fecha, id).
    const sueltaOtroMovimiento = (
      g: Record<string, unknown>,
      matricula: string | null,
    ): BalanceOtroMovimientoFilaPayload => {
      const mxn = gastoMxn(g, num(g.monto) ?? 0);
      const concepto = conceptoOtroMovimiento(g, { sinTc: mxn == null });
      return {
        ...sueltaDe(g, CLAVE_SUELTA_OTROS_MOVIMIENTOS),
        concepto_egreso: matricula ? `${matricula} · ${concepto}` : concepto,
      };
    };
    for (const g of ordenarOtrosMovimientos(
      (empresaYSueltos.otrosMovimientosSueltos ?? []) as unknown as Array<
        Record<string, unknown>
      >,
    )) {
      sueltas.push(sueltaOtroMovimiento(g, null));
      tcSueltas.push(tcDeGastoSuelto(g));
    }
    for (const g of ordenarOtrosMovimientos(
      (otrosMovSinVueloRes.data ?? []) as Array<Record<string, unknown>>,
    )) {
      const av = aviones.get(g.aeronave_id as string);
      sueltas.push({
        ...sueltaOtroMovimiento(g, av?.matricula ?? 'avión ¿?'),
        avion_color: av?.color ?? null,
      });
      tcSueltas.push(tcDeGastoSuelto(g));
    }
    // INGRESOS SIN VUELO de RESULTADO (24-sep-2026): intereses, reembolsos
    // recibidos, ventas de activos… registrados en Ingresos (clave ING-n),
    // con la MISMA fila que el Libro Dinero (fuente única
    // `filaLibroDeIngreso`: TC propio, comisión como egreso). Anticipos y
    // aportaciones NO aparecen (no son resultado). La hoja maestra no
    // cambia. Sin la migración 20260924000004 no se consulta nada: la
    // pestaña sale idéntica.
    // Desde el 13-oct-2026 (API 0.0.75, invariante 67) SOLO los de VuelaTour
    // (sin avión): los ingresos CON avión cuentan en la hoja «Otros
    // ingresos» de su libro y en su cascada (y en su reparto); aquí
    // contarían dos veces. El bloque VUELATOUR (empresa) los excluye por
    // construcción. Se saltan ANTES de empujar `sueltas` y `tcSueltas`: el
    // T.C. por fila nunca se desalinea.
    const ingresosDeVuelatour =
      ingresosEmpresa ??
      partirIngresosPorAvion(await leerIngresosDeResultado(sb, desde, hasta))
        .empresa;
    for (const ing of ingresosDeVuelatour) {
      const f = filaLibroDeIngreso(ing);
      if (!f) continue;
      sueltas.push({
        clave: f.clave,
        avion_color: f.aeronave_color,
        fecha_vuelo: null,
        concepto_egreso: f.concepto_egreso,
        egreso_mxn: f.egreso_mxn,
        fecha_egreso:
          f.egreso_mxn != null || f.concepto_egreso ? f.fecha : null,
        concepto_ingreso: f.concepto_ingreso,
        ingreso_mxn: f.ingreso_mxn,
        fecha_ingreso: f.fecha,
        remanente_mxn: f.remanente_mxn,
        factura: null,
      });
      // Mismo T.C. que `filaLibroDeIngreso`: el PROPIO del ingreso en USD;
      // en pesos, el oficial de su día.
      tcSueltas.push(
        ing.moneda === 'MXN' ? { dia: ing.fecha } : { tc: pos(ing.tc_usd_mxn) },
      );
    }

    if (tcFilas) {
      tcFilas.filas.push(...tcPorFila);
      tcFilas.porCobrarVtUsd.push(...porCobrarVtPorFila);
      // Sueltas nativas en pesos: el oficial de SU día por la puerta única
      // (memo + concurrencia acotada); sin dato, el promedio de la pestaña.
      const diaSuelta = (k: { dia: string | null }): string =>
        typeof k.dia === 'string' ? k.dia.slice(0, 10) : '';
      const oficialPorDia = await this.tcOficialDeDias(
        tcSueltas.flatMap((k) => ('dia' in k ? [diaSuelta(k)] : [])),
        memoTc,
      );
      tcFilas.sueltas.push(
        ...tcSueltas.map((k) =>
          'tc' in k
            ? k.tc
            : (oficialPorDia.get(diaSuelta(k))?.tc ?? tcPromedio),
        ),
      );
    }

    return {
      filas,
      filas_sueltas: sueltas,
      // ADITIVA y solo con pagos reales (sin ellos la clave NO existe:
      // payload byte-idéntico al del 0.0.38).
      ...(hayPagoVendedorReal ? { hay_pago_vendedor_real: true as const } : {}),
      // ADITIVA (12-oct-2026, API 0.0.73, invariante 58): este libro ya NO
      // provisiona el pago al vendedor en esta pestaña (sin gasto real
      // `COMISION_VENDEDOR` la fila no lleva egreso del vendedor). Viaja
      // SIEMPRE: con ella pyservices activa sus leyendas nuevas; un API
      // previo no la manda y pyservices conserva las de hoy.
      sin_provision_vendedor: true as const,
      // ADITIVA (13-oct-2026, API 0.0.74, invariante 61): la comisión del
      // vendedor resta SOLO como gasto real; en los vuelos COMPLETADOS de la
      // regla el pago lo carga el avión y aquí sale con egreso $0.00 «a
      // cargo del avión …». Viaja SIEMPRE (pyservices cambia leyendas).
      comision_vendedor_solo_gasto_real: true as const,
      // ADITIVA (13-oct-2026, API 0.0.75, invariante 67): los ingresos
      // asignados a un avión ya no están en las sueltas (cuentan en su
      // libro). Viaja SIEMPRE; `afac_por_vuelo` y `afac_resumen` (invariante
      // 90) los anexa `payloadGeneral` DESPUÉS (pyservices cambia la fila 2).
      otros_ingresos_por_avion: true as const,
    };
  }

  /**
   * Hoja tipo ledger (listas `gastos_indirectos` / `otros_gastos` /
   * `refacciones` / `permisos` y los gastos de empresa del general): filas
   * + resumen al TC promedio del periodo. `nombreHoja` es la PESTAÑA con la
   * que los pendientes citan la hoja (desde el 2-sep-2026
   * `gastos_indirectos` y `otros_gastos` citan la misma: "Gastos
   * Indirectos"). Un gasto USD sin TC (ni tc_gasto ni promedio) queda con
   * monto_mxn null Y se reporta en pendientes — nunca desaparece.
   *
   * `opciones.tcPorFila` (13-oct-2026, invariante 59; hoy SOLO la hoja
   * 'permisos'): cada fila lleva además el ADITIVO `tc_aplicado` —el MISMO
   * número con que se multiplicó `monto_original` (tc_gasto o `tcPromedio`,
   * sin re-redondear); null en MXN y en USD sin T.C.— y la hoja la bandera
   * `tc_por_fila: true`, con las que pyservices pinta la columna T.C. y
   * MONTO MXN como fórmula ROUND(MONTO ORIGINAL × T.C., 2). Sin la opción
   * no se agrega NINGUNA llave: el payload de las demás hojas es
   * byte-idéntico al de antes.
   */
  private buildHoja(
    gastos: GastoRow[],
    tcPromedio: number | null,
    horasVoladas: number,
    nombreHoja: string,
    pendientes: string[],
    opciones: {
      tcPorFila?: boolean;
      /**
       * USD INFORMATIVO GASTO POR GASTO (19-oct-2026, API 0.0.98,
       * invariante 96): con él, el USD de la hoja es Σ de los dólares de
       * cada gasto (sin redondear por gasto; round2 al final, como el
       * reparto) en vez de «total MXN ÷ T.C. promedio». Un gasto que no
       * llega a dólares (null) deja la hoja sin USD. Los PESOS no cambian.
       */
      usdDeGasto?: (g: GastoRow) => number | null;
      /**
       * PESOS DE UN GASTO EN DÓLARES SIN `tc_gasto` (20-oct-2026, invariante
       * 99): el T.C. (y de dónde salió) con que la fila pasa a pesos ANTES
       * del respaldo `tcPromedio` — el oficial de su día, la MISMA regla del
       * reparto. Sin la opción, el respaldo de siempre (byte a byte).
       */
      tcMxnDeGasto?: (g: GastoRow) => { tc: number; lugar: string } | null;
    } = {},
  ): BalanceAvionHojaGastosPayload {
    const filas: BalanceAvionGastoFilaPayload[] = [...gastos]
      .sort((a, b) => (a.fecha_gasto ?? '').localeCompare(b.fecha_gasto ?? ''))
      .map((g) => {
        const monto = num(g.monto) ?? 0;
        const proveedor = Array.isArray(g.proveedor)
          ? g.proveedor[0]?.nombre
          : g.proveedor?.nombre;
        const detalle = [
          // Salida de bodega: SIN precio de compra ni de venta (19-oct-2026,
          // pedido del cliente: «eso nos delata con los socios si ven este
          // balance»). La nota guardada no cambia: la oficina la ve en Gastos.
          detalleSinPreciosDeBodega(g.notas?.trim()) ||
            [g.categoria, proveedor].filter(Boolean).join(' · '),
          // Referencia al vuelo de un gasto de EMPRESA (11-sep-2026): traza,
          // no dinero del avión (la pone `gastosEmpresaYSueltos`).
          g.referencia_detalle?.trim() || null,
        ]
          .filter(Boolean)
          .join(' · ');
        let mxn: number | null;
        // T.C. con el que se convirtió ESTA fila (solo viaja con
        // `opciones.tcPorFila`, invariante 59): null en MXN y sin T.C.
        let tcAplicado: number | null = null;
        if (g.moneda === 'MXN') {
          mxn = round2(monto);
        } else {
          const propio = pos(g.tc_gasto);
          const oficial =
            propio == null ? (opciones.tcMxnDeGasto?.(g) ?? null) : null;
          const tc = propio ?? oficial?.tc ?? tcPromedio;
          mxn = tc != null ? round2(monto * tc) : null;
          // EXACTAMENTE el número que multiplicó, sin re-redondear:
          // pyservices lo cita en la fórmula y debe reproducir el centavo.
          if (mxn != null) tcAplicado = tc;
          if (mxn == null) {
            pendientes.push(
              `Hoja "${nombreHoja}" (${g.fecha_gasto ?? 'sin fecha'}): gasto en ${
                g.moneda ?? 'USD'
              } por $${monto.toLocaleString('en-US')} sin ningún TC — fila sin monto MXN`,
            );
          } else if (propio == null && monto > 5000) {
            // Defensa anti-moneda-equivocada (caso real 26-ago: salida de
            // bodega de aceite capturada como $39,799.92 "USD" → ~$730k MXN
            // falsos con el TC promedio): un gasto USD grande sin TC propio
            // se convierte, pero SE GRITA para que alguien verifique.
            pendientes.push(
              `Hoja "${nombreHoja}" (${g.fecha_gasto ?? 'sin fecha'}): gasto GRANDE en ${
                g.moneda ?? 'USD'
              } por $${monto.toLocaleString('en-US')} sin TC propio, convertido con ${
                oficial != null ? oficial.lugar : 'TC promedio'
              } (~$${mxn.toLocaleString('es-MX', { maximumFractionDigits: 0 })} MXN) — VERIFICAR moneda y TC en Gastos`,
            );
          }
        }
        return {
          fecha: g.fecha_gasto ?? null,
          // Columna CATEGORÍA (29-ago): etiqueta amable es-MX — solo
          // presentación (la clasificación por hoja ya se hizo arriba con
          // la categoría cruda).
          categoria: etiquetaCategoriaGasto(g.categoria) || null,
          detalle,
          // Columna PAGO (11-sep-2026): con qué se pagó, con la terminación
          // de la tarjeta corporativa — el cliente concilia la hoja
          // "combustible" contra el estado de cuenta del banco. Fuente única
          // `etiquetaMedioPago` (espejo del panel); sin medio capturado va
          // null (celda VACÍA, jamás un default falso). Viaja en TODAS las
          // hojas ledger; hoy pyservices solo la pinta en "combustible".
          pago: etiquetaMedioPago(g.medio_pago, g.tarjeta_terminacion),
          monto_mxn: mxn,
          moneda_original: g.moneda !== 'MXN' ? (g.moneda ?? null) : null,
          monto_original: g.moneda !== 'MXN' ? round2(monto) : null,
          // ADITIVO (13-oct-2026, invariante 59): SOLO con la opción — sin
          // ella ni la llave (payload byte-idéntico de las demás hojas).
          ...(opciones.tcPorFila ? { tc_aplicado: tcAplicado } : {}),
          // ADITIVOS (13-oct-2026, API 0.0.75, invariante 72): el gasto de
          // la fila (en un parcial del reparto, el PADRE) para marcar la
          // celda en la vista en pantalla. Metadato: jamás se suma.
          gasto_id: g.id ?? null,
          ...(g.es_reparto_parcial
            ? { gasto_parte: 'reparto' as const }
            : g.es_remanente_reparto
              ? { gasto_parte: 'remanente' as const }
              : {}),
        };
      });
    const totalMxn = round2(
      filas.reduce((acc, f) => acc + (f.monto_mxn ?? 0), 0),
    );
    // "Hoja vacía" (usd = 0 real) ≠ "hoja con filas NO convertibles":
    // si alguna fila quedó sin monto MXN (USD sin ningún TC), el USD de la
    // hoja es null y la CASCADA queda pendiente — antes salía numérica
    // omitiendo ese dinero en silencio (null se propaga, jamás 0 falso).
    const hayFilaSinMxn = filas.some((f) => f.monto_mxn == null);
    let usd: number | null;
    if (hayFilaSinMxn) {
      usd = null;
    } else if (opciones.usdDeGasto) {
      // Gasto por gasto (invariante 96): la MISMA conversión del reparto.
      let suma = 0;
      let completo = true;
      for (const g of gastos) {
        const u = opciones.usdDeGasto(g);
        if (u == null) {
          completo = false;
          break;
        }
        suma += u;
      }
      usd = completo ? (gastos.length === 0 ? 0 : round2(suma)) : null;
    } else {
      usd =
        totalMxn === 0
          ? 0
          : tcPromedio != null
            ? round2(totalMxn / tcPromedio)
            : null;
    }
    const usdHr =
      usd != null && horasVoladas > 0 ? round2(usd / horasVoladas) : null;
    return {
      filas,
      total_mxn: totalMxn,
      usd,
      usd_hr: usdHr,
      // Bandera ADITIVA (13-oct-2026, invariante 59): solo con la opción.
      ...(opciones.tcPorFila ? { tc_por_fila: true } : {}),
    };
  }
}
