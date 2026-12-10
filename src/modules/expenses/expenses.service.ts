import {
  assertGastoEnMesAbierto,
  assertMesAbierto,
  avionesDeGastoCandado,
  type GastoParaCandado,
} from '../../common/cierre-mes.lector';
import { cierreMesDisponible } from '../../common/cierre-mes-disponible.util';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  Optional,
  forwardRef,
} from '@nestjs/common';
import {
  inicioOficialDe,
  pisoDia,
  rangoConPiso,
} from '../../common/inicio-oficial.util';
import { SupabaseService } from '../supabase/supabase.service';
import { CajaChicaService } from '../caja-chica/caja-chica.service';
import {
  CONFIG_DIAS_GRACIA_GASTOS_SEMANA,
  ConfiguracionService,
} from '../configuracion/configuracion.service';
import {
  desgloseGastoLineas,
  tuaDetectadaIa,
  tuaIncluidaDe,
  tuaMontoDeIa,
} from '../../common/desglose-gasto.util';
// «TUA incluida en este gasto» (13-oct-2026, TUA sistémica, invariante 66):
// sonda ÚNICA de la columna y reglas puras del campo de oficina.
import {
  MIGRACION_TUA_INCLUIDA,
  tuaIncluidaDisponible,
} from '../../common/tua-incluida-disponible.util';
// AFAC POR VUELO (16-oct-2026, invariante 90): la marca «Pago de AFAC» del
// gasto (solo PERMISO, solo oficina) detrás de la sonda de la migración
// 20261016000005; con ella los marcados salen de la bandeja «sin avión».
import {
  afacRealDisponible,
  errorAfacRealNoDisponible,
} from '../../common/afac-real-disponible.util';
import {
  CATEGORIA_PAGO_AFAC,
  MENSAJE_PAGO_AFAC_SOLO_OFICINA,
  MENSAJE_PAGO_AFAC_SOLO_PERMISO,
  rolCapturaAfac,
} from '../../common/afac-real.util';
import { gastoRestaEnColumnasDelVuelo } from '../../common/costo-externo.util';
import {
  CODIGO_PAGO_OPERADOR,
  MENSAJE_PAGO_OPERADOR_CATEGORIA,
  MENSAJE_PAGO_OPERADOR_SIN_VUELO,
  MENSAJE_PAGO_OPERADOR_SOLO_OFICINA,
  mensajePagoOperadorVueloNoExterno,
  rolMarcaPagoOperador,
} from '../../common/pago-operador-externo.util';
import {
  CODIGO_TUA_INCLUIDA,
  MENSAJE_TUA_INCLUIDA_NO_DISPONIBLE,
  celdasTuaExcel,
  decidirTuaIncluidaEnUpdate,
  errorTuaIncluidaAlta,
} from './tua-incluida.util';
// GASTOS «POR PAGAR» (19-oct-2026, invariante 93): sonda ÚNICA de la
// columna `gasto.por_pagar` y reglas puras (tope de fecha, bandera al
// escribir, estado de pago, «marcar pagado», textos).
import {
  errorPorPagarNoDisponible,
  porPagarDisponible,
} from '../../common/por-pagar-disponible.util';
import {
  colsFacturacionNota,
  facturacionNotaDisponible,
} from '../../common/facturacion-nota-disponible.util';
import {
  CODIGO_POR_PAGAR_FECHA_FUTURA,
  MENSAJE_FECHA_FUTURA_CONCILIADO,
  MENSAJE_POR_PAGAR_CONCILIADO,
  MENSAJE_POR_PAGAR_FECHA_FUTURA,
  anexarEstadoPago,
  celdaPagoExcel,
  conEstadoPago,
  esMarcarPagado,
  esReplicaMarcarPagado,
  esRolCampo,
  fechaBonita,
  fechaMarcarPagado,
  fechaMaxGasto,
  mensajeFechaDespuesDeFinDeMes,
  mensajeFechaPagoYaRepuesta,
  porPagarFinal,
  porPagarVigente,
} from './por-pagar.util';
import { saldadoPorReposicion } from '../../common/caja-chica-saldo.util';
import {
  SEGUNDOS_URL_MINIATURA,
  SEGUNDOS_URL_PUNTUAL,
} from '../../common/url-firmada.util';
// FECHA DEL PAGO desde Conciliación (14-oct-2026, invariante 74): la
// decisión y los textos de `PATCH /v1/expenses/:id/fecha` (PURO).
import {
  GASTO_CAMBIO_FECHA_COLS,
  gastoCambioFechaCols,
  avionesParaTextos,
  decidirCambioFechaGasto,
  errorDeFechasCambio,
  fechaHoraCargaAlDia,
  type CambioFechaGastoRespuesta,
  type ErrorCambioFecha,
  type GastoCambioFecha,
} from './cambio-fecha-gasto.util';
import { faltanteDe } from '../conciliacion/conciliacion-parcial.util';
import {
  conteoFacturasDeGastos,
  detalleFacturasDeGasto,
} from '../facturacion/gasto-facturas.lector';
import type { FacturaDeGasto } from '../facturacion/gasto-facturas.util';
import { MEDIOS_BANCARIOS } from '../conciliacion/gastos-candidatos.util';
import {
  MEDIOS_SOLO_OFICINA,
  cuentaParaGuardar,
  mensajeMedioSoloOficina,
} from '../../common/medio-pago.util';
import { partesDisponibles } from '../../common/partes-disponible.util';
import { gastoFacturasDisponible } from '../../common/gasto-facturas-disponible.util';
import { ConciliacionService } from '../conciliacion/conciliacion.service';
import type { LigaCargosAGasto } from '../conciliacion/conciliacion.service';
import { errorCargosAGastoNoDisponible } from '../../common/omision-cargos-disponible.util';
import {
  conPrefijoNoSeRegistro,
  MENSAJE_CLIENT_REQUEST_ID_EN_USO,
  MENSAJE_CLIENT_REQUEST_ID_REQUERIDO,
  MENSAJE_CONCILIAR_SOLO_AL_CREAR,
  MENSAJE_GASTO_NO_REGISTRADO,
  MENSAJE_GASTO_SIN_VINCULAR,
  MENSAJE_INVENTARIO_NO_DESDE_CARGOS,
} from '../conciliacion/cargos-a-gasto.util';
// Refacción a Inventario/Tienda desde el alta (12-oct-2026, invariante 57):
// compra → recibir → precio → salida. Opcionales: sin los módulos (specs) el
// alta normal no se entera.
import { ComprasService } from '../compras/compras.service';
import {
  CATEGORIAS_NO_LIGABLES,
  type RolPagoCompra,
} from '../compras/compras.calculo';

/**
 * Compra a la que nace ligado un gasto (INTERNO, invariante 101: «Registrar
 * gasto» de una compra, `CompraGastoService`). Va en el MISMO INSERT:
 * `compra_id` + `compra_rol` (el CHECK `gasto_compra_rol_chk` las exige
 * juntas); nunca por el DTO público.
 */
export interface CompraDelGasto {
  id: string;
  rol: RolPagoCompra;
}
import { InventoryService } from '../inventory/inventory.service';
import { TipoMovimientoInventario } from '../inventory/dto/inventory.dto';
import {
  AVISO_INVENTARIO_NO_DISPONIBLE,
  CODIGO_INVENTARIO,
  MENSAJE_SOLO_AL_CREAR,
  MENSAJE_TC_REQUERIDO,
  NOTAS_COMPRA_REFACCION,
  avisoCompraNoCreada,
  avisoCompraNoRecibida,
  avisoItemNoExiste,
  avisoPrecioNoGuardado,
  avisoSalidaNoHecha,
  errorRefaccionInventario,
  lineaCompraDeRefaccion,
  mensajeDe,
  notasSalidaRefaccion,
  referenciaSalidaRefaccion,
  resultadoVacio,
  type ItemRefaccion,
  type RefaccionInventarioResultado,
} from './refaccion-inventario.util';
import {
  diaCancun,
  fechaHoraCancun,
  hoyCancun,
} from '../../common/fecha-cancun.util';
import {
  anexarSello,
  capturadoAhora,
  resolverCapturadoEn,
} from '../../common/capturado-en.util';
import {
  graciaSaneada,
  limiteCapturaMin,
  limiteEdicion,
} from '../../common/semana-gastos.util';
import { aplicarCas, conflictoVersion } from '../../common/version-cas.util';
import {
  diaReferenciaVentana,
  lineaSelloCorreccion,
  resolverSelloCorreccion,
} from './ventana-correccion.util';
// Folio del comprobante: fuente única con el cron `gastos-releer-folio`.
import {
  FOLIO_CANDADO_MIN,
  folioTicketDeLectura,
  normalizarFolio,
} from './folio-ticket.util';
import { notasConFactura } from './pistas-generar.util';
import {
  CATEGORIAS_REPARTIBLES,
  fetchRepartos,
  gastosConReparto,
  repartirPorcentajeCents,
} from '../../common/gasto-reparto.util';
// NÓMINA: reparto en PARTES IGUALES (16-oct-2026, invariante 91): la
// aritmética, el orden, los totales y los textos (PURO).
import {
  CODIGO_REPARTO_IGUALES,
  GASTO_REPARTO_IGUALES_COLS,
  MENSAJE_AERONAVE_INACTIVA,
  MENSAJE_GASTO_CON_VUELO,
  MENSAJE_GASTO_NO_EXISTE,
  REPARTO_IGUALES_LOTE_LECTURA,
  centavosDe,
  compararAvionesPorMatricula,
  compararPagosPorFecha,
  errorRepartoDeExcepcion,
  mensajeCategoriaNoRepartible,
  mensajeMontoMuyChico,
  montoDeCentavos,
  planRepartoIguales,
  totalesRepartoIguales,
  type ErrorRepartoIguales,
  type GastoRepartoIguales,
  type RespuestaRepartoIguales,
} from './reparto-iguales.util';
import { NotificationsService } from '../realtime/notifications.service';
import {
  PyservicesService,
  type TablaColumnaPayload,
  type TablaHojaPayload,
} from '../pyservices/pyservices.service';
import type { CargosDeGastoLeidos } from '../conciliacion/cargos-de-gasto.util';
import {
  embedFolioGasto,
  folioComprobanteDeFila,
} from '../../common/folio-comprobante.util';
import { serieFolioRecibidaDisponible } from '../../common/serie-folio-recibida-disponible.util';
import {
  COLUMNAS_BANCO_PRINCIPAL,
  COLUMNAS_HOJA_CARGOS_BANCO,
  conceptoDeGasto,
  etiquetaCargosGastoReporte,
  etiquetaEstadosCuentaReporte,
  filasHojaCargosBanco,
  NOTA_DETALLE_BANCO_NO_DISPONIBLE,
  NOTA_FOLIOS_NO_DISPONIBLES,
  notaTruncadoXlsx,
  PAGINA_XLSX_GASTOS,
  subtituloHojaCargosBanco,
  TEXTO_DETALLE_BANCO_NO_DISPONIBLE,
  TITULO_HOJA_CARGOS_BANCO,
  TOPE_XLSX_GASTOS,
} from './gastos-xlsx.util';
import { VisionService } from '../vision/vision.service';
import { IaUsoService } from '../ia-uso/ia-uso.service';
import { Rol } from '../../common/types/auth.types';
import {
  CATEGORIA_GASTOS_PERSONALES,
  CATEGORIA_NOMINA,
  CODIGO_CATEGORIA_SOLO_DIRECCION,
  categoriaVedadaAUsuario,
  esAdminODireccion,
  mensajeCategoriaVedada,
  type CategoriaConAccesoPorPersona,
} from '../../common/roles.util';
import { normalizarTc } from '../../common/tc.util';
import {
  CATEGORIAS_GASTO_SIN_AVION,
  CATEGORIAS_SOLO_OFICINA,
  categoriaEsDeEmpresa,
  categoriaExigeVuelo,
  categoriaDeCheckExigeVuelo,
  categoriaExigeVueloSiempre,
  destinoCategoriaGasto,
  etiquetaCategoriaGasto,
  mensajeCategoriaSinMigracion,
  mensajeCategoriaSoloOficina,
} from '../../common/categoria-gasto.util';
import {
  COLUMNA_UNIDAD_NEGOCIO,
  NOMBRE_TIENDA,
  UNIDAD_TIENDA,
  categoriaPermitidaEnTienda,
  esGastoDeTienda,
  motivoNoEsDeTienda,
  type UnidadNegocio,
} from '../../common/unidad-negocio.util';
import {
  acoplarTarjetaEnUpdate,
  cruzarMedioConIa,
  etiquetaMedioPago,
  mensajeCheckGasto,
  terminacionPrevia,
} from './medio-tarjeta.util';
import { estadoBancoGasto, etiquetaEstadoBanco } from './estado-banco.util';
import { celdaAvionGasto } from './gasto-avion.util';
import { etiquetaComprobante } from '../../common/comprobante.util';
import {
  etiquetaFacturacion,
  MENSAJE_FACTURACION_NOTA_REQUERIDA,
  MENSAJE_NO_OBTENIDA_SIN_MIGRACION,
  cuboFacturacionEfectivo,
  esNoObtenida,
  mensajeEstatusSinMigracion,
  filtroFacturacion,
} from '../../common/facturacion-gasto.util';
import { CategoriaGasto, MedioPago } from './dto/expenses.dto';
import { combustibleAeronaveDisponible } from '../../common/combustible-disponible.util';
import {
  anexarLineaUnica,
  ajustarCombustiblePatch,
  avisoCombustibleCorregido,
  reescribirLineaCombustible,
  resolverTipoCombustible,
  type ResultadoTipoCombustible,
} from '../../common/combustible.util';
import type {
  CambioFechaGastoDto,
  CreateGastoDto,
  CreateTarifaAerodromoDto,
  GenerarPistasDto,
  ListGastosQuery,
  RefaccionInventarioDto,
  UpdateGastoDto,
  UpdateTarifaAerodromoDto,
} from './dto/expenses.dto';
import {
  DUP_DIAS_CON_PROVEEDOR,
  DUP_DIAS_SIN_PROVEEDOR,
  parecidosDe,
  rangoDeLectura,
} from './gastos-parecidos.util';

const COLS =
  'id, vuelo_id, aeronave_id, escala_id, usuario_captura_id, categoria, monto, propina, moneda, tc_gasto, fecha_gasto, proveedor_id, medio_pago, tarjeta_terminacion, cuenta_bancaria_id, litros, tipo_combustible, lugar, fecha_hora_carga, estatus_comprobante, estatus_facturacion, foto_url, valor_ia_extraido, conciliado, duplicado_sospechado, folio_ticket, origen, factura_recibida_id, notas, requiere_visto_bueno, visto_bueno_por, visto_bueno_at, verificado_por, verificado_at, compra_id, compra_rol, unidad_negocio, capturado_en, created_at, updated_at, es_pago_operador_externo';

/**
 * Prefijo del aviso ⚠ "avión del gasto ≠ avión del tramo" que se anexa a
 * `notas` (ver `avisoAvionDistintoAlTramo`). Es la clave para RETIRAR el
 * aviso anterior al recalcularlo (nunca se apilan dos, ni queda uno viejo
 * cuando el tramo cambió o se limpió).
 */
const AVISO_AVION_TRAMO_PREFIX = '⚠ el gasto se asignó a ';

/** Notas sin ninguna línea de aviso avión≠tramo (null si no queda nada). */
function quitarAvisoAvionTramo(
  notas: string | null | undefined,
): string | null {
  if (!notas) return null;
  const limpias = notas
    .split('\n')
    .filter((l) => !l.trim().startsWith(AVISO_AVION_TRAMO_PREFIX))
    .join('\n')
    .replace(/\n+$/, '');
  return limpias.trim() ? limpias : null;
}

/**
 * Día Cancún del `capturado_en` CRUDO de un alta (gastos por pagar,
 * invariante 93): solo decide si hay que consultar la sonda. null si no
 * viene o no se puede leer (el 400 lo da `resolverCapturadoEn`).
 */
function diaCapturaApp(valor: string | null | undefined): string | null {
  if (valor == null || valor === '') return null;
  const ms = Date.parse(String(valor).trim());
  if (!Number.isFinite(ms)) return null;
  return hoyCancun(new Date(ms));
}

/**
 * Rechazo de la FECHA DEL PAGO desde Conciliación (invariante 74) con su
 * `code` y `details` estables: el AllExceptionsFilter expone `error` como
 * `code` y `details` tal cual (400 fechas; 409 los candados).
 */
function excepcionCambioFecha(
  e: ErrorCambioFecha,
): BadRequestException | ConflictException {
  const cuerpo = {
    message: e.message,
    error: e.code,
    ...(e.details ? { details: e.details } : {}),
  };
  return e.status === 400
    ? new BadRequestException(cuerpo)
    : new ConflictException(cuerpo);
}

// Para el panel admin: nombres legibles de proveedor, avión, persona que
// capturó y folio del vuelo (para linkear al detalle). `compra` = la compra
// de refacciones de la que este gasto es un PAGO (28-ago): el equipo la ve
// como "un solo gasto"; se liga/desliga SOLO desde /v1/compras.
// `vuelo.fecha_vuelo` (ADITIVO, 19-oct-2026, API 0.0.96, invariante 94): el
// panel pinta la fecha del vuelo bajo «Vuelo #375» en la tabla de Gastos.
const LIST_EMBEDS =
  ', proveedor:proveedor!proveedor_id(nombre), aeronave:aeronave!aeronave_id(matricula), captura:usuario!usuario_captura_id(nombre), verificador:usuario!gasto_verificado_por_fkey(nombre), vuelo:vuelo!vuelo_id(folio, fecha_vuelo, es_externo, operador_externo), cuenta:cuenta_bancaria!cuenta_bancaria_id(alias, banco, moneda, tipo), repartos:gasto_reparto(aeronave_id, monto, aeronave:aeronave_id(matricula)), compra:compra!compra_id(id, folio, referencia, estado, proveedor:proveedor!proveedor_id(nombre))';
const LIST_COLS = `${COLS}${LIST_EMBEDS}`;

/**
 * Medios de pago que cruzan con el banco: los únicos cuyos gastos pueden
 * traer cargos ligados. Se LEEN de la fuente única `MEDIOS_BANCARIOS` de
 * conciliación (hasta el 13-oct-2026 era una copia a mano; con «Pago
 * domiciliado», invariante 64, una copia olvidada dejaba al gasto sin
 * auto-cruce ni aditivos de pago parcial).
 */
const MEDIOS_PAGO_BANCARIOS: readonly string[] = MEDIOS_BANCARIOS;

/** Ventana en días para considerar dos gastos como posible duplicado.
 *  Ampliada de 3→7 (con proveedor) y 1→3 (sin proveedor) en ago 2026: el
 *  mismo ticket capturado "días después" por otra persona se escapaba. */
const DUP_DAYS = DUP_DIAS_CON_PROVEEDOR;
const DUP_DAYS_SIN_PROVEEDOR = DUP_DIAS_SIN_PROVEEDOR;

/** Lo que se lee de cada gasto PARECIDO a uno marcado «¿Duplicado?»
 *  (0.0.157): lo necesario para compararlos sin abrir el otro. */
const PARECIDO_COLS =
  'id, monto, moneda, fecha_gasto, categoria, proveedor_id, medio_pago, tarjeta_terminacion, lugar, notas, vuelo_id, conciliado, duplicado_sospechado, estatus_comprobante, foto_url, folio_ticket, origen, capturado_en, created_at, proveedor:proveedor!proveedor_id(nombre), aeronave:aeronave!aeronave_id(matricula), captura:usuario!usuario_captura_id(nombre), vuelo:vuelo!vuelo_id(folio)';
/** Página y tope de esa lectura: pasado el tope no se anota nada. */
const PARECIDOS_PAGINA = 1000;
const PARECIDOS_UNIVERSO_TOPE = 5000;

/** Tramo al que se enlaza un gasto, con su avión YA resuelto con herencia
 *  (`escala.aeronave_id ?? vuelo.aeronave_id`) — regla B 28-ago-2026. */
interface TramoGastoRef {
  escala_id: string;
  vuelo_id: string;
  /** Avión que voló el tramo (herencia aplicada); null si el vuelo no tiene. */
  aeronave_id: string | null;
  matricula: string | null;
  /** Etiqueta "CUN→MID" para mensajes. */
  tramo: string;
}

/**
 * Campos de un PATCH de gasto que mueven dinero o de mes (candado
 * MES_CERRADO, invariante 89). Lo demás es clasificación y no se bloquea.
 */
const CAMPOS_GASTO_CANDADO_MES = [
  'monto',
  'moneda',
  'tc_gasto',
  'fecha_gasto',
  'vuelo_id',
  'escala_id',
  'aeronave_id',
  'categoria',
  'medio_pago',
  'propina',
  'tua_incluida',
  'litros',
  // Invariante 90: marcar/desmarcar «Pago de AFAC» mueve el dinero de un
  // mes (sale o entra a la hoja «permisos» del avión y al reparto).
  'es_pago_afac',
  // Invariante 110: marcar/desmarcar «pago al operador externo» cambia el
  // costo del vuelo en su mes (el cotizado deja de sumar o vuelve a sumar).
  'es_pago_operador_externo',
  // Invariante 93: RE-PROGRAMAR (`por_pagar` ⇒ true) saca un EFECTIVO del
  // libro de caja chica: un mes cerrado no se toca. «Marcar pagado» SIN
  // cambio de fecha (⇒ false) NO entra (acuerdo del 19-oct-2026: no mueve
  // ningún libro; ver `tocaCandadoMesCerrado`); con otra fecha entra por
  // `fecha_gasto`.
  'por_pagar',
] as const;

/**
 * ¿El UPDATE de un gasto pasa por el candado MES_CERRADO? Sí, si trae
 * cualquiera de `CAMPOS_GASTO_CANDADO_MES`, salvo `por_pagar: false` (marcar
 * pagado): esa bandera sola no mueve balance, reparto ni Libro Dinero (el
 * gasto ya contaba en el mes de su fecha) y la caja chica no entra al
 * snapshot del cierre (acuerdo entre repos del 19-oct-2026, revisión del
 * lote «por pagar»).
 */
function tocaCandadoMesCerrado(cols: Record<string, unknown>): boolean {
  return CAMPOS_GASTO_CANDADO_MES.some(
    (k) => k in cols && !(k === 'por_pagar' && cols.por_pagar === false),
  );
}

@Injectable()
export class ExpensesService {
  private readonly logger = new Logger(ExpensesService.name);

  constructor(
    private readonly supabase: SupabaseService,
    private readonly notifications: NotificationsService,
    private readonly pyservices: PyservicesService,
    private readonly vision: VisionService,
    private readonly configuracion: ConfiguracionService,
    private readonly cajaChica: CajaChicaService,
    private readonly iaUso: IaUsoService,
    // Auto-cruce con el banco al capturar/editar un gasto bancario
    // (15-sep-2026). @Optional + forwardRef: es un efecto SECUNDARIO
    // best-effort — si el módulo no está disponible (specs, arranque
    // parcial), el alta del gasto no se entera siquiera.
    @Optional()
    @Inject(forwardRef(() => ConciliacionService))
    private readonly conciliacion?: ConciliacionService,
    // Refacción a Inventario/Tienda (invariante 57). @Optional: los specs
    // que arman el servicio a mano no los pasan y el alta normal no los usa.
    @Optional()
    @Inject(forwardRef(() => ComprasService))
    private readonly compras?: ComprasService,
    @Optional()
    @Inject(forwardRef(() => InventoryService))
    private readonly inventory?: InventoryService,
  ) {}

  /**
   * AUTO-CRUCE con el banco, best-effort (15-sep-2026). Un gasto capturado
   * DESPUÉS de importar el estado de cuenta jamás se cruzaba solo: el
   * auto-cruce vivía únicamente dentro del bucle de importación y el
   * operador tenía que acordarse de volver a Conciliación y vincular a
   * mano. Se dispara con `void` (nunca bloquea ni falla el alta/edición) y
   * solo liga si hay UN cargo pendiente inequívoco.
   */
  private cruzarConBancoBestEffort(
    gasto: Record<string, unknown> | null | undefined,
    userId: string,
  ): void {
    const id = gasto?.id as string | undefined;
    if (!id || !this.conciliacion) return;
    if (gasto?.conciliado === true) return;
    const medio = (gasto?.medio_pago as string | null) ?? '';
    if (!MEDIOS_PAGO_BANCARIOS.includes(medio)) return;
    // GASTOS POR PAGAR (invariante 93, revisión P14a): un por pagar VIGENTE
    // todavía no se pagó: ningún cargo ya importado puede ser su pago (el
    // alta o la re-programación lo ligaban a otro cargo del mismo monto en
    // ±3 días). Marcarlo pagado sí cruza, con la fecha REAL. Sin la
    // migración la fila no trae `por_pagar` ⇒ PAGADO ⇒ como siempre.
    if (gasto && porPagarVigente(gasto, hoyCancun())) return;
    void this.conciliacion
      .intentarCruzarGasto(id, userId)
      .catch((err) =>
        this.logger.warn(
          `Auto-cruce con el banco del gasto ${id} falló: ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
  }

  /**
   * Columnas de `gasto` que lee/devuelve este servicio: `COLS` + la columna
   * `tua_incluida` SOLO con la migración 20261013000008 aplicada (sonda
   * ÚNICA, REGLA DURA de la invariante 66). El cast conserva el tipo
   * literal (patrón `aeronaveCols()` de aircraft.service).
   */
  private async cols(): Promise<typeof COLS> {
    const extra = await this.colsOpcionales();
    return (extra ? `${COLS}${extra}` : COLS) as typeof COLS;
  }

  /**
   * «NO OBTENIDA» (2-nov-2026, invariante 115): el motivo
   * (`facturacion_nota`) es OBLIGATORIO al marcarla y se limpia al cambiar a
   * otro estatus (salvo nota explícita). La columna SOLO se escribe con la
   * migración 20261102000001: sin ella, pedir NO_OBTENIDA o mandar una nota
   * ⇒ 400 legible; una nota ausente ni se nombra. `destino` = lo que va a la
   * BD (el payload del alta o el DTO del PATCH); `actual` = la fila vigente
   * si el PATCH ya la leyó (si no, con `gastoId` se lee el motivo vigente
   * para conservarlo cuando solo se reafirma el estatus).
   */
  private async prepararNotaFacturacion(
    dto: { estatus_facturacion?: string; facturacion_nota?: string | null },
    destino: Record<string, unknown>,
    actual: Record<string, unknown> | null,
    gastoId: string | null,
  ): Promise<void> {
    const pideNoObtenida = esNoObtenida(dto.estatus_facturacion);
    const traeNota = dto.facturacion_nota !== undefined;
    if (!pideNoObtenida && !traeNota && dto.estatus_facturacion === undefined)
      return;
    const notaDto = traeNota ? (dto.facturacion_nota ?? '').trim() : undefined;
    const notaOk = await facturacionNotaDisponible(this.supabase.service);
    if (!notaOk) {
      if (pideNoObtenida || notaDto) {
        throw new BadRequestException({
          message: MENSAJE_NO_OBTENIDA_SIN_MIGRACION,
          error: 'NO_OBTENIDA_NO_DISPONIBLE',
        });
      }
      delete destino.facturacion_nota;
      return;
    }
    if (pideNoObtenida) {
      let notaVigente = actual?.facturacion_nota as string | null | undefined;
      if (notaDto === undefined && notaVigente === undefined && gastoId) {
        const { data } = await this.supabase.service
          .from('gasto')
          .select('facturacion_nota')
          .eq('id', gastoId)
          .maybeSingle();
        notaVigente = (data?.facturacion_nota as string | null) ?? null;
      }
      const nota = notaDto !== undefined ? notaDto : (notaVigente ?? '').trim();
      if (!nota) {
        throw new BadRequestException({
          message: MENSAJE_FACTURACION_NOTA_REQUERIDA,
          error: 'FACTURACION_NOTA_REQUERIDA',
        });
      }
      destino.facturacion_nota = nota.slice(0, 500);
      return;
    }
    if (dto.estatus_facturacion !== undefined) {
      // Otro estatus: el motivo de «no obtenida» deja de aplicar.
      destino.facturacion_nota = notaDto ? notaDto.slice(0, 500) : null;
      return;
    }
    destino.facturacion_nota = notaDto ? notaDto.slice(0, 500) : null;
  }

  /** `LIST_COLS` con `tua_incluida` detrás de la sonda (ver `cols()`). */
  private async listCols(): Promise<typeof LIST_COLS> {
    const extra = await this.colsOpcionales();
    return (
      extra ? `${COLS}${extra}${LIST_EMBEDS}` : LIST_COLS
    ) as typeof LIST_COLS;
  }

  /**
   * Columnas OPCIONALES de `gasto` (con coma inicial), cada una detrás de su
   * sonda: `tua_incluida` (invariante 66), `es_pago_afac` (invariante 90:
   * la lista y el detalle devuelven la marca) y `por_pagar` (invariante 93:
   * con ella cada fila gana además `estado_pago`). Sin migraciones, ''.
   */
  private async colsOpcionales(): Promise<string> {
    const sb = this.supabase.service;
    const [tua, afac, porPagar, nota] = await Promise.all([
      tuaIncluidaDisponible(sb),
      afacRealDisponible(sb),
      porPagarDisponible(sb),
      facturacionNotaDisponible(sb),
    ]);
    return `${tua ? ', tua_incluida' : ''}${afac ? ', es_pago_afac' : ''}${porPagar ? ', por_pagar' : ''}${colsFacturacionNota(nota)}`;
  }

  /**
   * Marca «Pago de AFAC» (invariante 90) en el ALTA, ANTES de tocar la BD:
   * sin la migración, `true` ⇒ 503 y `false` se ignora; un rol de campo que
   * manda `true` ⇒ 403 (un `false` de campo se ignora); `true` fuera de
   * Permiso ⇒ 400. Deja la llave en el DTO solo si debe escribirse.
   */
  private async validarPagoAfacAlta(
    dto: CreateGastoDto,
    rol: Rol | undefined,
  ): Promise<void> {
    if (dto.es_pago_afac === undefined) return;
    if (dto.es_pago_afac !== true) {
      // `false` = el default de la columna: nada que escribir.
      delete dto.es_pago_afac;
      return;
    }
    if (!(await afacRealDisponible(this.supabase.service))) {
      throw errorAfacRealNoDisponible();
    }
    if (!rolCapturaAfac(rol)) {
      throw new ForbiddenException({
        message: MENSAJE_PAGO_AFAC_SOLO_OFICINA,
        error: 'PAGO_AFAC_SOLO_OFICINA',
      });
    }
    if ((dto.categoria as string) !== CATEGORIA_PAGO_AFAC) {
      throw new BadRequestException({
        message: MENSAJE_PAGO_AFAC_SOLO_PERMISO,
        error: 'PAGO_AFAC_SOLO_PERMISO',
      });
    }
  }

  /**
   * Marca «Pago de AFAC» (invariante 90) en el PATCH, con el gasto VIGENTE:
   * igual al vigente ⇒ se quita del DTO (el diálogo «Verificar» y la app
   * reenvían la fila; no escribe ni dispara el candado); distinta ⇒ sin la
   * migración 503 (un `false` se ignora), rol de campo 403, `true` con
   * categoría efectiva ≠ Permiso 400.
   */
  private async validarPagoAfacPatch(
    dto: UpdateGastoDto,
    rol: Rol | undefined,
    actual: { categoria?: string; es_pago_afac?: boolean | null } | null,
  ): Promise<void> {
    if (dto.es_pago_afac === undefined) return;
    // `null` (revisión 16-oct-2026): `@IsOptional` lo deja pasar y `cols =
    // { ...dto }` lo escribiría sobre una columna NOT NULL (23502 ⇒ 500).
    // null = «no tocar», como ausente.
    if (dto.es_pago_afac === null) {
      delete dto.es_pago_afac;
      return;
    }
    const disponible = await afacRealDisponible(this.supabase.service);
    if (!disponible) {
      if (dto.es_pago_afac === true) throw errorAfacRealNoDisponible();
      delete dto.es_pago_afac;
      return;
    }
    const vigente = actual?.es_pago_afac === true;
    if (dto.es_pago_afac === vigente) {
      delete dto.es_pago_afac;
      return;
    }
    if (!rolCapturaAfac(rol)) {
      throw new ForbiddenException({
        message: MENSAJE_PAGO_AFAC_SOLO_OFICINA,
        error: 'PAGO_AFAC_SOLO_OFICINA',
      });
    }
    const categoriaEf =
      (dto.categoria as string | undefined) ?? actual?.categoria;
    if (dto.es_pago_afac === true && categoriaEf !== CATEGORIA_PAGO_AFAC) {
      throw new BadRequestException({
        message: MENSAJE_PAGO_AFAC_SOLO_PERMISO,
        error: 'PAGO_AFAC_SOLO_PERMISO',
      });
    }
  }

  /**
   * Marca «es el pago al operador externo» (27-oct-2026, invariante 110) en
   * el ALTA, ANTES de tocar la BD: `false`/ausente no escribe nada (default
   * de la columna); `true` exige rol de oficina (403), vuelo ligado (400),
   * categoría que resta en las columnas del vuelo (400) y vuelo cubierto por
   * externo (400). Deja la llave en el DTO solo si debe escribirse. El
   * `vuelo_id` ya viene resuelto desde el tramo (regla B) cuando se llama.
   */
  private async validarPagoOperadorAlta(
    dto: CreateGastoDto,
    rol: Rol | undefined,
  ): Promise<void> {
    if (dto.es_pago_operador_externo === undefined) return;
    if (dto.es_pago_operador_externo !== true) {
      delete dto.es_pago_operador_externo;
      return;
    }
    await this.assertPuedeMarcarPagoOperador(
      rol,
      dto.vuelo_id ?? null,
      dto.categoria,
    );
  }

  /**
   * La misma marca en el PATCH, con el gasto VIGENTE: igual al vigente o
   * `null` ⇒ se quita del DTO (los diálogos reenvían la fila; no escribe ni
   * dispara el candado); distinta ⇒ rol de oficina (403) y, al MARCAR, las
   * reglas del alta sobre el estado FUSIONADO (vuelo y categoría del DTO o
   * los vigentes). Desmarcar solo pide el rol.
   */
  private async validarPagoOperadorPatch(
    dto: UpdateGastoDto,
    rol: Rol | undefined,
    actual: {
      categoria?: string;
      vuelo_id?: string | null;
      es_pago_operador_externo?: boolean | null;
    } | null,
  ): Promise<void> {
    if (dto.es_pago_operador_externo === undefined) return;
    if (dto.es_pago_operador_externo === null) {
      delete dto.es_pago_operador_externo;
      return;
    }
    const vigente = actual?.es_pago_operador_externo === true;
    if (dto.es_pago_operador_externo === vigente) {
      delete dto.es_pago_operador_externo;
      return;
    }
    if (!rolMarcaPagoOperador(rol)) {
      throw new ForbiddenException({
        message: MENSAJE_PAGO_OPERADOR_SOLO_OFICINA,
        error: CODIGO_PAGO_OPERADOR.SOLO_OFICINA,
      });
    }
    if (dto.es_pago_operador_externo === true) {
      // El panel manda null para «quitar el vuelo» (IsOptional lo deja pasar).
      const vueloDto = (dto as { vuelo_id?: string | null }).vuelo_id;
      const vueloEf =
        vueloDto === undefined ? (actual?.vuelo_id ?? null) : vueloDto;
      await this.assertPuedeMarcarPagoOperador(
        rol,
        vueloEf,
        dto.categoria ?? actual?.categoria,
      );
    }
  }

  /** Las reglas de la marca (invariante 110), compartidas por alta y PATCH. */
  private async assertPuedeMarcarPagoOperador(
    rol: Rol | undefined,
    vueloId: string | null,
    categoria: string | undefined,
  ): Promise<void> {
    if (!rolMarcaPagoOperador(rol)) {
      throw new ForbiddenException({
        message: MENSAJE_PAGO_OPERADOR_SOLO_OFICINA,
        error: CODIGO_PAGO_OPERADOR.SOLO_OFICINA,
      });
    }
    if (!vueloId) {
      throw new BadRequestException({
        message: MENSAJE_PAGO_OPERADOR_SIN_VUELO,
        error: CODIGO_PAGO_OPERADOR.SIN_VUELO,
      });
    }
    if (!gastoRestaEnColumnasDelVuelo(categoria)) {
      throw new BadRequestException({
        message: MENSAJE_PAGO_OPERADOR_CATEGORIA,
        error: CODIGO_PAGO_OPERADOR.CATEGORIA,
      });
    }
    const { data: vuelo, error } = await this.supabase.service
      .from('vuelo')
      .select('id, folio, es_externo')
      .eq('id', vueloId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!vuelo) {
      throw new BadRequestException('El vuelo seleccionado no existe.');
    }
    if (vuelo.es_externo !== true) {
      throw new BadRequestException({
        message: mensajePagoOperadorVueloNoExterno(
          vuelo.folio as number | null,
        ),
        error: CODIGO_PAGO_OPERADOR.VUELO_NO_EXTERNO,
      });
    }
  }

  /**
   * Gastos por avión/categoría en Excel (respeta los filtros del listado).
   * 13-oct-2026 (invariante 71): se lee PAGINADO (`listParaXlsx`; antes un
   * solo range de 5000 que PostgREST cortaba en 1000 sin avisar) y, con
   * `detalleBanco` (ADMIN / FACTURACION, `puedeVerDetalleBanco`), la
   * pestaña de siempre gana al FINAL «Factura», «Cargo del banco» y «Estado
   * de cuenta» y se agrega la pestaña «Cargos del banco» (un par gasto ×
   * cargo por fila) — todo del lector único `leerCargosDeGastos`. Sin la
   * opción, el libro de siempre (raíz, sin `hojas`).
   */
  async listXlsx(
    filters: ListGastosQuery,
    opts: { detalleBanco?: boolean } = {},
  ): Promise<Buffer> {
    const { data, count, truncado } = await this.listParaXlsx(filters);
    // GASTOS POR PAGAR (invariante 93): columna FINAL «Pago» SOLO con la
    // migración (sin ella el libro sale byte a byte). La sonda ya la resolvió
    // `list()` (memoria): no agrega consultas.
    const conPago = await porPagarDisponible(this.supabase.service);
    const hoyPago = hoyCancun();
    // Etiquetas legibles (el reporte lo lee gente de oficina, no la BD).
    // Medio de pago: fuente única `etiquetaMedioPago` (medio-tarjeta.util).
    // Comprobante = qué entregó el piloto (documento físico); Facturación =
    // seguimiento de oficina (¿ya tenemos factura?). Son cosas distintas.
    const columnas: TablaColumnaPayload[] = [
      { label: 'Fecha' },
      { label: 'Categoría' },
      // Concepto (pedido de oficina 11-sep-2026): la primera línea de las
      // notas del gasto (lo que capturó el piloto / la IA), o el lugar si no
      // hay notas — sin esto el Excel no decía QUÉ se compró.
      { label: 'Concepto' },
      // Avión (15-oct-2026): dice LO MISMO que la columna «Avión · vuelo» de
      // la tabla del panel, con la MISMA precedencia (`celdaAvionGasto`).
      { label: 'Avión' },
      { label: 'Proveedor' },
      { label: 'Capturó' },
      { label: 'Medio pago' },
      // Cuenta (20-oct-2026, invariante 98): de dónde salió una
      // transferencia, un pago domiciliado o un pago por Paywise.
      { label: 'Cuenta' },
      // Banco (9-oct-2026): ¿ya cruzó con el estado de cuenta? Conciliado /
      // Parcial / Sin conciliar; vacío en pagos que no se concilian
      // (`etiquetaEstadoBanco`, fuente única con el panel).
      { label: 'Banco' },
      { label: 'Comprobante' },
      { label: 'Facturación' },
      { label: 'Moneda' },
      { label: 'Monto', tipo: 'money' },
      // TUA (13-oct-2026, invariante 66): la que SEPARAN los libros
      // (`celdasTuaExcel` → `trasladosEmbebidosDeGasto`, prioridad única);
      // «Oficina» = la fijó la oficina (0 = sin TUA); «IA» = la leyó la IA.
      { label: 'TUA incluida', tipo: 'money' },
      { label: 'Origen TUA' },
      // Momento REAL de captura (7-sep-2026), hora Cancún — aparte de la
      // fecha del consumo. Texto ya formateado: pyservices no formatea fechas.
      { label: 'Capturado' },
      // «Pago» (19-oct-2026, invariante 93): «Por pagar · vence 20-oct-2026»
      // / «Vencido desde 20-oct-2026» / vacía (pagado). Solo con la migración.
      ...(conPago ? [{ label: 'Pago' }] : []),
    ];
    const filas = data.map((g) => {
      const x = g;
      const proveedor = x.proveedor as { nombre?: string } | null;
      const captura = x.captura as { nombre?: string } | null;
      const medio = (x.medio_pago as string) ?? '';
      const comp = (x.estatus_comprobante as string) ?? '';
      const fact = (x.estatus_facturacion as string) ?? '';
      return [
        (x.fecha_gasto as string) ?? '',
        etiquetaCategoriaGasto(x.categoria as string | null),
        conceptoDeGasto(x),
        // «Repartido: N4142R, N621TX», «Personal», «VuelaTour (ref. N4142R)»,
        // la matrícula o «Falta avión» (= la bandeja de pendientes). Antes
        // decía «Repartido (N)», la matrícula o «(pendiente)» y contradecía
        // a la tabla (hallazgo #20 de la revisión del panel de Gastos).
        celdaAvionGasto(x),
        proveedor?.nombre ?? '',
        captura?.nombre ?? '',
        etiquetaMedioPago(medio),
        (x.cuenta as { alias?: string } | null)?.alias ?? '',
        etiquetaEstadoBanco(estadoBancoGasto(x)),
        // Dos opciones (14-sep-2026): «Con comprobante» / «Sin
        // comprobante» — la palabra «Factura» salió de esta columna para
        // que no se confunda con el semáforo de facturación de al lado.
        etiquetaComprobante(comp),
        etiquetaFacturacion(fact),
        (x.moneda as string) ?? '',
        Number(x.monto),
        ...celdasTuaExcel(x),
        fechaHoraCancun(
          (x.capturado_en as string | null) ?? (x.created_at as string),
        ),
        ...(conPago ? [celdaPagoExcel(x, hoyPago)] : []),
      ];
    });
    // Resumen del periodo por categoría (y moneda: un total MXN+USD mezclado
    // sería una mentira numérica): responde "¿cuánto se gastó en COMIDA este
    // mes?" de un vistazo, arriba del listado.
    const porCategoria = new Map<string, number>();
    for (const g of data) {
      const x = g;
      const monto = Number(x.monto);
      if (!Number.isFinite(monto)) continue;
      const clave = `${etiquetaCategoriaGasto(x.categoria as string | null) || '—'} (${(x.moneda as string) ?? '?'})`;
      porCategoria.set(clave, (porCategoria.get(clave) ?? 0) + monto);
    }
    const resumen: Array<[string, number]> = [...porCategoria.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([clave, total]) => [clave, Math.round(total * 100) / 100]);

    // Reporte de EFECTIVOS por persona (pedido de oficina, ago 2026): cuánto
    // trae cada quien en efectivo y cuánto de eso ya se facturó — por moneda,
    // que un total MXN+USD mezclado sería mentira numérica.
    // El «Efectivo de la empresa» (20-oct-2026, invariante 97) no lo trae
    // nadie: va en su propio renglón («Efectivo de la empresa …»).
    const porPersona = new Map<string, number>();
    for (const g of data) {
      const x = g;
      const deLaEmpresa = (x.medio_pago as string) === 'EFECTIVO_EMPRESA';
      if ((x.medio_pago as string) !== 'EFECTIVO' && !deLaEmpresa) continue;
      const monto = Number(x.monto);
      if (!Number.isFinite(monto)) continue;
      const nombre =
        (x.captura as { nombre?: string } | null)?.nombre ?? 'Sin capturador';
      // Fuente: estatus_facturacion (seguimiento de oficina). El comprobante
      // NO sirve aquí: la app marca FACTURA con cualquier foto.
      // TRES cubos desde el 14-sep-2026: lo que la oficina marcó «No
      // requiere factura» no es facturado NI está por facturar — meterlo en
      // cualquiera de los otros dos sería una cifra falsa.
      const estatusFact = (x.estatus_facturacion as string) ?? '';
      // Cuatro cubos desde el 2-nov-2026 (NO_OBTENIDA aparte; fuente única).
      const facturado = cuboFacturacionEfectivo(estatusFact);
      const clave = deLaEmpresa
        ? `Efectivo de la empresa ${facturado} (${(x.moneda as string) ?? '?'})`
        : `Efectivo ${facturado} · ${nombre} (${(x.moneda as string) ?? '?'})`;
      porPersona.set(clave, (porPersona.get(clave) ?? 0) + monto);
    }
    for (const [clave, total] of [...porPersona.entries()].sort()) {
      resumen.push([clave, Math.round(total * 100) / 100]);
    }
    // INICIO OFICIAL (invariante 86, revisión 16-oct): el subtítulo dice el
    // periodo que de verdad trae el libro (el `desde` subido), no el pedido;
    // con vuelo/compra no hay piso (mismo criterio que `list`).
    const desdeRotulo =
      filters.vuelo_id || filters.compra_id
        ? filters.desde
        : pisoDia(filters.desde, await inicioOficialDe(this.configuracion));
    const rango =
      desdeRotulo || filters.hasta
        ? ` · ${desdeRotulo ?? 'inicio'} a ${filters.hasta ?? 'hoy'}`
        : '';
    // Invariante 91: el libro dice qué categoría dejó fuera («sin Nómina»).
    const sinCategoria = filters.excluir_categoria
      ? ` · sin ${etiquetaCategoriaGasto(filters.excluir_categoria)}`
      : '';
    // Invariante 118: y si dejó fuera (o trae solo) los gastos de compras.
    const compras = filters.sin_compras
      ? ' · sin compras de refacciones'
      : filters.solo_compras
        ? ' · solo compras de refacciones'
        : '';
    // Invariante 123: y si dejó fuera la categoría REFACCION completa.
    const refacciones = filters.sin_refacciones ? ' · sin refacciones' : '';
    // Día Cancún (no UTC): de noche el UTC ya cambió de fecha.
    const subtitulo = `Generado ${this.cancunDate(new Date().toISOString())}${rango}${sinCategoria}${compras}${refacciones}${truncado ? notaTruncadoXlsx(data.length, count) : ''}`;
    if (!opts.detalleBanco) {
      return this.pyservices.generateTablaXlsx({
        titulo: 'Gastos por avión / categoría',
        subtitulo,
        resumen_titulo: 'Total del periodo por categoría',
        resumen,
        columnas,
        filas,
      });
    }

    // ---- Detalle del banco (ADMIN / FACTURACION, invariante 71) ----
    const det = await this.detalleBancoParaExcel(data);
    const leidos = det.leidos;
    const folios = det.folios;
    const estados = data.map((x) => estadoBancoGasto(x));
    const folioDe = (id: string): string =>
      folios ? (folios.get(id) ?? '') : '';
    const filasConBanco = data.map((x, i) => {
      const id = x.id as string;
      const estado = estados[i];
      if (!leidos) {
        // Lectura caída: se AVISA en las filas que sí tienen banco (jamás
        // una celda vacía que parezca «sin cargo»).
        const aviso =
          estado === 'CONCILIADO' || estado === 'PARCIAL'
            ? TEXTO_DETALLE_BANCO_NO_DISPONIBLE
            : '';
        return [...filas[i], folioDe(id), aviso, aviso];
      }
      const cargos = leidos.get(id)?.cargos ?? [];
      return [
        ...filas[i],
        folioDe(id),
        etiquetaCargosGastoReporte({
          estado,
          cargos,
          monto: Number(x.monto),
          moneda: typeof x.moneda === 'string' ? x.moneda : null,
          faltante: x.faltante == null ? null : Number(x.faltante),
          tcGasto: normalizarTc(x.tc_gasto),
        }),
        etiquetaEstadosCuentaReporte(cargos),
      ];
    });
    const hojas: TablaHojaPayload[] = [
      {
        titulo: 'Gastos por avión / categoría',
        subtitulo: `${subtitulo}${leidos ? '' : NOTA_DETALLE_BANCO_NO_DISPONIBLE}${folios ? '' : NOTA_FOLIOS_NO_DISPONIBLES}`,
        resumen_titulo: 'Total del periodo por categoría',
        resumen,
        columnas: [...columnas, ...COLUMNAS_BANCO_PRINCIPAL],
        filas: filasConBanco,
      },
    ];
    if (leidos) {
      const detalle: Array<Array<string | number | null>> = [];
      const resaltes: Array<{ fila: number; col: number }> = [];
      data.forEach((x, i) => {
        const id = x.id as string;
        const deGasto = leidos.get(id);
        if (!deGasto || deGasto.cargos.length === 0) return;
        const r = filasHojaCargosBanco({
          fila: x,
          leidos: deGasto,
          etiquetaBanco: etiquetaEstadoBanco(estados[i]),
          folio: folioDe(id),
        });
        for (const z of r.resaltes) {
          resaltes.push({ fila: z.fila + detalle.length, col: z.col });
        }
        detalle.push(...r.filas);
      });
      hojas.push({
        titulo: TITULO_HOJA_CARGOS_BANCO,
        subtitulo: subtituloHojaCargosBanco(rango, detalle.length > 0),
        columnas: [...COLUMNAS_HOJA_CARGOS_BANCO],
        filas: detalle,
        resaltes,
      });
    }
    // Como la auditoría Paywise: con `hojas`, la raíz solo nombra el libro.
    return this.pyservices.generateTablaXlsx({
      titulo: 'Gastos por avión / categoría',
      subtitulo,
      columnas: [{ label: 'Resumen' }],
      filas: [],
      hojas,
    });
  }

  /**
   * Todas las filas del filtro en páginas de `PAGINA_XLSX_GASTOS` (el
   * `max-rows` de PostgREST) hasta `tope`. `truncado` = se llegó al tope y
   * quedaron filas (el subtítulo lo avisa). Cada página pasa por `list()`
   * (mismos filtros, aditivos y desempate por id).
   */
  private async listParaXlsx(
    filters: ListGastosQuery,
    tope: number = TOPE_XLSX_GASTOS,
  ): Promise<{
    data: Array<Record<string, unknown>>;
    count: number;
    truncado: boolean;
  }> {
    const data: Array<Record<string, unknown>> = [];
    let count = 0;
    for (let offset = 0; offset < tope; offset += PAGINA_XLSX_GASTOS) {
      const page = await this.list({
        ...filters,
        limit: Math.min(PAGINA_XLSX_GASTOS, tope - offset),
        offset,
      });
      count = page.count;
      data.push(...page.data);
      if (page.data.length < PAGINA_XLSX_GASTOS || data.length >= page.count) {
        break;
      }
    }
    return {
      data,
      count,
      truncado: data.length >= tope && count > data.length,
    };
  }

  /**
   * Número de factura de cada gasto (`folioComprobanteDeFila`, la fuente
   * única de conciliación) en lotes de 200. `serie`/`folio` de la factura
   * recibida SOLO con su sonda (REGLA DURA de la invariante 44). Un error
   * se LANZA (quien llama pone el aviso).
   */
  private async foliosDeGastos(
    ids: ReadonlyArray<string>,
  ): Promise<Map<string, string | null>> {
    const embed = embedFolioGasto(
      await serieFolioRecibidaDisponible(this.supabase.service),
    );
    const unicos = [...new Set(ids.filter(Boolean))];
    const out = new Map<string, string | null>();
    for (let i = 0; i < unicos.length; i += 200) {
      const { data, error } = await this.supabase.service
        .from('gasto')
        .select(`id, ${embed}`)
        .in('id', unicos.slice(i, i + 200));
      if (error) throw new Error(error.message);
      for (const f of (data ?? []) as unknown as Array<
        Record<string, unknown>
      >) {
        if (typeof f.id === 'string') out.set(f.id, folioComprobanteDeFila(f));
      }
    }
    return out;
  }

  /**
   * Las DOS lecturas del detalle del banco del Excel, INDEPENDIENTES y
   * best-effort: (a) los cargos de los gastos conciliados o con algo
   * vinculado (`leerCargosDeGastos`, sin la vista: `monto_vinculado` y
   * `faltante` ya vienen de `list()`, que lee la misma vista); (b) los
   * números de factura de todos. null = esa lectura falló (o no hay módulo
   * de conciliación): el Excel lo AVISA, nunca lo calla.
   */
  private async detalleBancoParaExcel(
    data: ReadonlyArray<Record<string, unknown>>,
  ): Promise<{
    leidos: Map<string, CargosDeGastoLeidos> | null;
    folios: Map<string, string | null> | null;
  }> {
    let leidos: Map<string, CargosDeGastoLeidos> | null = null;
    try {
      if (!this.conciliacion) {
        throw new Error('el módulo de conciliación no está disponible');
      }
      const conAlgo = data
        .filter((x) => x.conciliado === true || Number(x.monto_vinculado) > 0)
        .map((x) => ({
          id: x.id as string,
          moneda: typeof x.moneda === 'string' ? x.moneda : null,
        }));
      leidos =
        conAlgo.length > 0
          ? await this.conciliacion.leerCargosDeGastos(conAlgo, {
              vista: false,
            })
          : new Map<string, CargosDeGastoLeidos>();
    } catch (err) {
      this.logger.warn(
        `Excel de gastos sin el detalle del banco: ${err instanceof Error ? err.message : String(err)}`,
      );
      leidos = null;
    }
    let folios: Map<string, string | null> | null = null;
    try {
      folios = await this.foliosDeGastos(data.map((x) => x.id as string));
    } catch (err) {
      this.logger.warn(
        `Excel de gastos sin los números de factura: ${err instanceof Error ? err.message : String(err)}`,
      );
      folios = null;
    }
    return { leidos, folios };
  }

  async list(filters: ListGastosQuery) {
    // GASTOS POR PAGAR (19-oct-2026, invariante 93): `?por_pagar` filtra por
    // el estado de pago (≠ PAGADO = `por_pagar` y sin conciliar). Sin la
    // migración ningún gasto está por pagar: `true` ⇒ lista vacía SIN leer
    // nada y `false` ⇒ todos (la consulta no nombra la columna).
    const filtroPorPagar =
      filters.por_pagar != null
        ? await porPagarDisponible(this.supabase.service)
        : false;
    if (filters.por_pagar === true && !filtroPorPagar) {
      return {
        data: [] as Array<Record<string, unknown>>,
        count: 0,
        limit: filters.limit,
        offset: filters.offset,
      };
    }
    let q = this.supabase.service
      .from('gasto')
      .select(await this.listCols(), { count: 'exact' });
    // orden=captura (7-sep): "lo último que capturaron" sin importar la fecha
    // del ticket. Default: fecha del consumo y, dentro del día, llegada.
    // `id` = desempate ESTABLE (13-oct-2026, invariante 71): en prod hay 17
    // grupos (40 gastos) con la misma fecha_gasto + created_at y 4 grupos (79
    // gastos) con el mismo capturado_en + created_at; con offset, una página
    // podía repetir o saltarse filas (Excel paginado y `listGastosAll` del
    // panel).
    q =
      filters.orden === 'captura'
        ? q
            .order('capturado_en', { ascending: false, nullsFirst: false })
            .order('created_at', { ascending: false })
            .order('id', { ascending: true })
        : q
            .order('fecha_gasto', { ascending: false })
            .order('created_at', { ascending: false })
            .order('id', { ascending: true });
    q = q.range(filters.offset, filters.offset + filters.limit - 1);

    if (filters.vuelo_id) q = q.eq('vuelo_id', filters.vuelo_id);
    if (filters.aeronave_id) q = q.eq('aeronave_id', filters.aeronave_id);
    if (filters.compra_id) q = q.eq('compra_id', filters.compra_id);
    if (filters.usuario_captura_id)
      q = q.eq('usuario_captura_id', filters.usuario_captura_id);
    if (filters.categoria) q = q.eq('categoria', filters.categoria);
    // NÓMINA FUERA DE GASTOS (16-oct-2026, invariante 91): el módulo Gastos
    // manda `excluir_categoria=NOMINA` (vive en su propio módulo). Es la
    // MISMA consulta que pagina y cuenta (`count: 'exact'`), así que vale para
    // la lista, su conteo, la bandeja, duplicados, `orden=captura` y el Excel
    // (`listParaXlsx` pasa por aquí). Con `categoria` igual ⇒ lista vacía.
    if (filters.excluir_categoria)
      q = q.neq('categoria', filters.excluir_categoria);
    // COMPRAS FUERA DE GASTOS (6-nov-2026, invariante 118): el módulo Gastos
    // manda `sin_compras=true` (los pagos de una compra de refacciones viven
    // en Inventario/Tienda → Compras, como la nómina en su módulo) y la lista
    // «Gastos de compras» manda `solo_compras=true`. Es la MISMA consulta
    // única: lista, conteo, bandeja, duplicados, `orden=captura` y Excel.
    // Conciliación, balance, reparto y dashboards NO pasan por aquí: siguen
    // contando esos gastos.
    if (filters.sin_compras) q = q.is('compra_id', null);
    if (filters.solo_compras) q = q.not('compra_id', 'is', null);
    // LAS REFACCIONES VIVEN EN COMPRAS DE LA TIENDA (6-nov-2026, invariante
    // 123; pedido de Pablo: «sacar de Gastos todo lo que tenga que ver con
    // refacciones»): el módulo Gastos manda `sin_refacciones=true` junto con
    // `sin_compras`. Deja fuera TODA la categoría REFACCION: las compras
    // capturadas como gasto (viven en «Refacciones por convertir» de Compras
    // de la tienda) y las salidas de bodega (cargo del cardex al avión).
    // Misma consulta única; balance, reparto, conciliación y la app no lo
    // mandan y siguen leyéndolas.
    if (filters.sin_refacciones) {
      q = q.neq('categoria', CategoriaGasto.REFACCION);
    }
    // UNIDAD DE NEGOCIO (10-dic-2026, invariante 153): `unidad=TIENDA` =
    // SOLO el dinero que salió por la tienda (sus pagos de compras y sus
    // gastos propios: la pantalla «Gastos» de Air Shop); `unidad=VUELATOUR`
    // = todo lo demás (lo manda el módulo Gastos). Sin el parámetro, las
    // dos, como siempre (la app y la conciliación no lo mandan). Misma
    // consulta única: lista, conteo, bandeja, duplicados y Excel.
    if (filters.unidad) q = q.eq(COLUMNA_UNIDAD_NEGOCIO, filters.unidad);
    if (filters.estatus_comprobante)
      q = q.eq('estatus_comprobante', filters.estatus_comprobante);
    // NO_FACTURADA = pendiente o solicitada (para "todo lo que falta por
    // facturar" en un solo filtro; lo usa el link del pre-cierre). Desde el
    // 14-sep-2026 es un `in` explícito y NO `!= FACTURADA`: con el `neq`,
    // los NO_FACTURABLE caían en la bandeja de "falta por facturar" y el
    // conteo del pre-cierre dejaba de cuadrar con la lista.
    const filtroFact = filtroFacturacion(filters.estatus_facturacion);
    if (filtroFact?.op === 'in')
      q = q.in('estatus_facturacion', [...filtroFact.valores]);
    else if (filtroFact?.op === 'eq')
      q = q.eq('estatus_facturacion', filtroFact.valor);
    if (filters.medio_pago) q = q.eq('medio_pago', filters.medio_pago);
    // INICIO OFICIAL (16-oct-2026, invariante 86): piso sobre `fecha_gasto`
    // en la tabla, la bandeja, `orden=captura`, duplicados y el Excel. NO
    // con `vuelo_id` ni `compra_id`: son los gastos DE un registro abierto
    // por id (detalle del vuelo, pagos de una compra de inventario) y se
    // ven completos. Un `hasta` anterior al inicio ⇒ lista vacía (gte+lte).
    const inicio =
      filters.vuelo_id || filters.compra_id
        ? null
        : await inicioOficialDe(this.configuracion);
    const desdeGasto = pisoDia(filters.desde, inicio);
    if (desdeGasto) q = q.gte('fecha_gasto', desdeGasto);
    if (filters.hasta) q = q.lte('fecha_gasto', filters.hasta);
    // Fecha de CAPTURA (28-ago): "lo que capturaron esta semana" aunque el
    // ticket traiga otra fecha — así el panel muestra lo mismo que la app.
    // Desde el 7-sep sobre `capturado_en` (momento REAL de captura, que en
    // capturas sin señal es anterior a `created_at`); cortes en día Cancún.
    if (filters.capturado_desde)
      q = q.gte('capturado_en', `${filters.capturado_desde}T00:00:00-05:00`);
    if (filters.capturado_hasta)
      q = q.lte('capturado_en', `${filters.capturado_hasta}T23:59:59-05:00`);
    // Pendiente = sin avión asignado (la bandeja debe quedar siempre vacía).
    if (filters.pendientes === true) {
      // Quedan FUERA de la bandeja (mismo criterio que el pre-cierre y que
      // alerts.service, o el conteo no cuadra — fuente única
      // `CATEGORIAS_GASTO_SIN_AVION`):
      //  - LAS DE EMPRESA (11-sep-2026: OTRO, NOMINA, GASOLINA, FIJO,
      //    VISITA): gasto de VuelaTour, CON o SIN vuelo — se administran en
      //    la pantalla Otros gastos. Antes la lista era literal y el `.or`
      //    dejaba «OTRO CON vuelo» dentro: un pendiente de un dinero que ya
      //    no es de ningún avión.
      //  - INDIRECTO: por diseño no lleva avión.
      //  - PERSONAL_DUENO (26-ago): jamás lleva avión/vuelo — sería un
      //    pendiente eterno (se administra en Gastos personales).
      //  - SERVICIOS NO se excluye: como REFACCION, sin avión SÍ es
      //    pendiente.
      //  - COMISION_VENDEDOR_AVION NO se excluye A PROPÓSITO (13-oct-2026,
      //    invariante 61): es la restricción de PostgREST — un literal que el
      //    enum de la BD no conoce revienta este `not.in` (22P02). Una
      //    «(avión)» de un vuelo sin avión sale aquí (la salida es
      //    reclasificarla a «(VuelaTour)»).
      q = q
        .is('aeronave_id', null)
        // La tienda es otro negocio (invariante 153): sus gastos nunca
        // llevan avión — no son pendientes de VuelaTour.
        .neq(COLUMNA_UNIDAD_NEGOCIO, UNIDAD_TIENDA)
        .not('categoria', 'in', `(${CATEGORIAS_GASTO_SIN_AVION.join(',')})`);
    }
    if (filters.duplicados === true) q = q.eq('duplicado_sospechado', true);
    // Pagos de AFAC (invariante 90): un marcado lo paga VuelaTour — no es
    // pendiente de avión (≡ esPagoAfac: el trigger
    // trg_gasto_pago_afac_solo_permiso impide la marca fuera de PERMISO). El
    // filtro `pago_afac` lista solo los marcados. Sin la migración, nada.
    if (
      (filters.pendientes === true || filters.pago_afac != null) &&
      (await afacRealDisponible(this.supabase.service))
    ) {
      if (filters.pendientes === true) q = q.eq('es_pago_afac', false);
      if (filters.pago_afac != null)
        q = q.eq('es_pago_afac', filters.pago_afac);
    }
    // Conciliación con el banco (9-oct-2026, pedido de oficina: «un apartado
    // que me diga si el gasto está conciliado»): `gasto.conciliado` lo
    // escribe solo la BD al cubrir el gasto con cargos (invariante de la
    // conciliación); false incluye los cubiertos a medias.
    if (filters.conciliado != null) q = q.eq('conciliado', filters.conciliado);
    // Estado de pago (invariante 93; la regla vive en `estadoPagoGasto`:
    // conciliado ⇒ PAGADO aunque la columna siga en true).
    if (filtroPorPagar && filters.por_pagar === true) {
      q = q.eq('por_pagar', true).eq('conciliado', false);
    } else if (filtroPorPagar && filters.por_pagar === false) {
      q = q.or('por_pagar.eq.false,conciliado.eq.true');
    }

    const { data, error, count } = await q;
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as Array<Record<string, unknown>>;
    // ADITIVO (invariante 93): `estado_pago` solo en filas leídas con la
    // columna `por_pagar` (sin la migración, la fila sale igual).
    anexarEstadoPago(rows, hoyCancun());
    await this.anexarPagosDeCompra(rows);
    await this.anexarConciliacionParcial(rows);
    // ADITIVO (16-oct-2026, invariante 87): cuántas facturas recibidas
    // amparan cada gasto («Facturada · 5»).
    await this.anexarConteoFacturas(rows);
    // ADITIVO (3-dic-2026, invariante 151): con cuáles gastos se parece
    // cada «¿Duplicado?» (`parecidos`, `parecidos_total`).
    await this.anexarParecidos(rows);
    // ADITIVO (13-oct-2026, invariante 66): la TUA que separa la LECTURA de
    // la IA, ignorando la de la oficina («La IA detectó una TUA de $X»).
    // Puro, sin consulta.
    for (const r of rows) {
      r.tua_detectada_ia = tuaDetectadaIa(r);
    }
    return {
      data: rows,
      count: count ?? 0,
      limit: filters.limit,
      offset: filters.offset,
    };
  }

  /**
   * `monto_vinculado` / `faltante` / `parcial` (aditivos, 14-sep-2026): con
   * pagos parciales un gasto bancario puede tener cargos ligados sin estar
   * `conciliado` — el selector «Vincular gasto» del panel necesita ver
   * «faltan $X de $Y» para elegir bien. Se consultan los gastos de medio
   * BANCARIO y (13-oct-2026, invariante 71) los NO bancarios que pueden
   * tener un cargo ligado con justificación (invariante 48: todo menos
   * BODEGA) y siguen sin conciliar: una consulta `in` por lotes, y si falla
   * no rompe el listado (el dato es presentación). Una fila no bancaria
   * recibe los aditivos SOLO si tiene algo ligado (si no, queda byte a byte
   * igual): así un efectivo ligado a medias dice «Parcial» y no «—».
   */
  private async anexarConciliacionParcial(
    rows: Array<Record<string, unknown>>,
  ): Promise<void> {
    const esBancario = (r: Record<string, unknown>) =>
      MEDIOS_PAGO_BANCARIOS.includes(r.medio_pago as string);
    const noBancarioLigable = (r: Record<string, unknown>) =>
      !esBancario(r) && r.medio_pago !== 'BODEGA' && r.conciliado !== true;
    const ids = [
      ...new Set(
        rows
          .filter((r) => esBancario(r) || noBancarioLigable(r))
          .map((r) => r.id as string)
          .filter(Boolean),
      ),
    ];
    if (ids.length === 0) return;
    const suma = new Map<string, number>();
    try {
      const CHUNK = 200;
      // 1 cargo ↔ N gastos (2-oct-2026, migración 20261002000002): con la
      // puente, lo vinculado sale de `v_gasto_conciliacion` (Σ `monto_parte`
      // no cruzadas; con parte cruzada, el monto del gasto) — nunca el
      // |monto| del movimiento, que en un lote paga VARIOS gastos.
      const conPartes = await partesDisponibles(this.supabase.service);
      for (let i = 0; i < ids.length; i += CHUNK) {
        if (conPartes) {
          const { data, error } = await this.supabase.service
            .from('v_gasto_conciliacion')
            .select('gasto_id, monto_vinculado')
            .in('gasto_id', ids.slice(i, i + CHUNK));
          if (error) throw new Error(error.message);
          for (const v of (data ?? []) as Array<Record<string, unknown>>) {
            if (typeof v.gasto_id !== 'string') continue;
            const n = Math.round((Number(v.monto_vinculado) || 0) * 100) / 100;
            if (n > 0) suma.set(v.gasto_id, n);
          }
          continue;
        }
        const { data, error } = await this.supabase.service
          .from('movimiento_bancario')
          .select('gasto_id, monto')
          .in('gasto_id', ids.slice(i, i + CHUNK));
        if (error) throw new Error(error.message);
        for (const m of data ?? []) {
          const gid = m.gasto_id as string | null;
          if (!gid) continue;
          const v = (suma.get(gid) ?? 0) + (Math.abs(Number(m.monto)) || 0);
          suma.set(gid, Math.round(v * 100) / 100);
        }
      }
    } catch (err) {
      this.logger.warn(
        `No se pudo leer lo conciliado por gasto: ${err instanceof Error ? err.message : String(err)}`,
      );
      return;
    }
    for (const r of rows) {
      if (esBancario(r)) {
        const ligado = suma.get(r.id as string) ?? 0;
        r.monto_vinculado = ligado;
        r.faltante = faltanteDe(Number(r.monto), ligado);
        r.parcial = ligado > 0 && r.conciliado !== true;
        continue;
      }
      if (!noBancarioLigable(r)) continue;
      const ligado = suma.get(r.id as string) ?? 0;
      if (!(ligado > 0)) continue;
      r.monto_vinculado = ligado;
      r.faltante = faltanteDe(Number(r.monto), ligado);
      r.parcial = r.conciliado !== true;
    }
  }

  /**
   * `parecidos` / `parecidos_total` (ADITIVOS, 3-dic-2026, invariante 151):
   * con cuáles gastos se parece HOY cada fila marcada «¿Duplicado?». La
   * bandera no guarda con quién chocó y solo la lleva el capturado después,
   * así que la oficina no podía compararlos. Se vuelve a aplicar la regla
   * del alta (`gastos-parecidos.util`, PURO) sobre UNA lectura por página
   * (los montos de los marcados, ±7 días de sus fechas); sin marcados no se
   * lee nada. `parecidos: []` = «ya no hay otro igual» (se borró o se
   * corrigió). Es presentación: si la lectura falla o rebasa el tope, la
   * fila sale SIN las llaves (el panel no afirma nada), nunca con un 500.
   */
  private async anexarParecidos(
    rows: Array<Record<string, unknown>>,
  ): Promise<void> {
    const marcados = rows.filter((r) => r.duplicado_sospechado === true);
    if (marcados.length === 0) return;
    const rango = rangoDeLectura(marcados);
    if (!rango) return;
    const universo: Array<Record<string, unknown>> = [];
    try {
      for (let desde = 0; ; desde += PARECIDOS_PAGINA) {
        const { data, error } = await this.supabase.service
          .from('gasto')
          .select(PARECIDO_COLS)
          .in('monto', rango.montos)
          .gte('fecha_gasto', rango.desde)
          .lte('fecha_gasto', rango.hasta)
          .order('fecha_gasto', { ascending: true })
          .order('id', { ascending: true })
          .range(desde, desde + PARECIDOS_PAGINA - 1);
        if (error) throw new Error(error.message);
        const pagina = (data ?? []) as unknown as Array<
          Record<string, unknown>
        >;
        universo.push(...pagina);
        if (pagina.length < PARECIDOS_PAGINA) break;
        if (universo.length >= PARECIDOS_UNIVERSO_TOPE) {
          this.logger.warn(
            `Parecidos de duplicados: más de ${PARECIDOS_UNIVERSO_TOPE} gastos por revisar; no se anota nada`,
          );
          return;
        }
      }
    } catch (err) {
      this.logger.warn(
        `No se pudieron leer los parecidos de los duplicados: ${err instanceof Error ? err.message : String(err)}`,
      );
      return;
    }
    for (const r of marcados) {
      const { parecidos, total } = parecidosDe(r, universo);
      r.parecidos = parecidos;
      r.parecidos_total = total;
    }
  }

  /**
   * `facturas_n` (ADITIVO, 16-oct-2026, invariante 87) = cuántas facturas
   * recibidas amparan el gasto (puente `gasto_factura_recibida`; sin la
   * migración, 1 si tiene `factura_recibida_id`). Es presentación: si la
   * lectura falla la lista sale sin la llave, nunca con un 500.
   */
  private async anexarConteoFacturas(
    rows: Array<Record<string, unknown>>,
  ): Promise<void> {
    if (rows.length === 0) return;
    try {
      const conteo = await conteoFacturasDeGastos(
        this.supabase.service,
        rows.map((r) => ({
          id: String(r.id),
          factura_recibida_id: (r.factura_recibida_id as string | null) ?? null,
        })),
      );
      for (const r of rows) r.facturas_n = conteo.get(String(r.id)) ?? 0;
    } catch (err) {
      this.logger.warn(
        `No se pudo contar las facturas de los gastos: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Facturas del gasto para el DETALLE (`GET /v1/expenses/:id`, roles de
   * oficina; ADITIVO, 16-oct-2026, invariante 87): `facturas` (principal
   * primero), `facturas_avisos` (Σ facturas vs monto, no bloqueante) y
   * `facturas_multiples` (la migración está aplicada ⇒ el panel AGREGA en
   * vez de reemplazar). Si la lectura falla, el detalle no se cae y lleva
   * `facturas_error: true` + `facturas_multiples` (de la sonda) SIN
   * `facturas`: así el panel distingue «falló la lectura» (ofrece Reintentar)
   * de un API previo sin las llaves.
   */
  async facturasDelGasto(gasto: Record<string, unknown>): Promise<
    | {
        facturas: FacturaDeGasto[];
        facturas_avisos: string[];
        facturas_multiples: boolean;
      }
    | { facturas_error: true; facturas_multiples: boolean }
  > {
    try {
      const det = await detalleFacturasDeGasto(this.supabase.service, {
        id: String(gasto.id),
        factura_recibida_id:
          (gasto.factura_recibida_id as string | null) ?? null,
        monto: gasto.monto,
        moneda: gasto.moneda,
      });
      return {
        facturas: det.facturas,
        facturas_avisos: det.avisos,
        facturas_multiples: det.multiples,
      };
    } catch (err) {
      this.logger.warn(
        `No se pudieron leer las facturas del gasto ${String(gasto.id)}: ${err instanceof Error ? err.message : String(err)}`,
      );
      const multiples = await gastoFacturasDisponible(
        this.supabase.service,
      ).catch(() => false);
      return { facturas_error: true, facturas_multiples: multiples };
    }
  }

  /**
   * `compra.n_pagos` = cuántos gastos componen la compra de la que este
   * gasto es un pago (el panel lo usa para mostrar "1 de N" y para avisar
   * antes de desligar el último). Conteo REAL en una sola consulta sobre
   * las compras de la página; los gastos sin compra no cambian.
   */
  private async anexarPagosDeCompra(
    rows: Array<Record<string, unknown>>,
  ): Promise<void> {
    const ids = Array.from(
      new Set(
        rows
          .map((r) => r.compra_id)
          .filter((v): v is string => typeof v === 'string'),
      ),
    );
    if (ids.length === 0) return;
    const { data, error } = await this.supabase.service
      .from('gasto')
      .select('compra_id')
      .in('compra_id', ids);
    if (error) throw new Error(error.message);
    const conteo = new Map<string, number>();
    for (const g of (data ?? []) as Array<{ compra_id: string | null }>) {
      if (!g.compra_id) continue;
      conteo.set(g.compra_id, (conteo.get(g.compra_id) ?? 0) + 1);
    }
    for (const r of rows) {
      const compraId = r.compra_id;
      if (typeof compraId !== 'string') continue;
      const compra = (r.compra as Record<string, unknown> | null) ?? null;
      r.compra = {
        ...(compra ?? { id: compraId }),
        n_pagos: conteo.get(compraId) ?? 0,
      };
    }
  }

  async findById(id: string) {
    const { data, error } = await this.supabase.service
      .from('gasto')
      .select(await this.cols())
      .eq('id', id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw new NotFoundException(`Gasto ${id} not found`);
    // ADITIVO (13-oct-2026): la TUA que detecta la lectura de la IA; y
    // (19-oct-2026, invariante 93) `estado_pago` con la migración.
    return conEstadoPago(
      {
        ...data,
        tua_detectada_ia: tuaDetectadaIa(data),
      },
      hoyCancun(),
    );
  }

  /**
   * Sugerencia de asignación para un gasto de la bandeja: ¿a qué vuelo/avión
   * pertenece? Candidatos DETERMINISTAS = vuelos donde el capturista voló o
   * fue de apoyo (piloto/copiloto/apoyo/por tramo) con fecha a ±3 días del
   * gasto. Si hay
   * exactamente UNO el mismo día → match por regla. Si hay varios → Claude
   * elige usando notas/lugar vs la ruta. Sin candidatos o sin IA → sin match
   * (la asignación queda manual: la IA propone, el humano confirma).
   */
  async sugerirAsignacion(gastoId: string) {
    const gasto = await this.findById(gastoId);
    const fecha = gasto.fecha_gasto as string | null;
    const capturo = gasto.usuario_captura_id as string | null;
    const sinMatch = (razon: string) => ({
      sugerido: null,
      confianza: 0,
      razon,
      fuente: 'regla' as const,
      candidatos: [] as Array<Record<string, unknown>>,
    });
    if (!fecha || !capturo) {
      return sinMatch(
        'El gasto no tiene fecha o capturista para buscar vuelos.',
      );
    }

    // Vuelos propios en ±3 días de la fecha del gasto. Los CANCELADOS
    // también (regla del cliente 28-ago-2026): el piloto que voló a recoger,
    // le cancelaron y regresó ferry SÍ gastó en ese vuelo — su gasto se liga
    // ahí y cuenta en el balance/reparto. Solo quedan fuera los externos.
    const base = new Date(`${fecha}T12:00:00-05:00`);
    const lo = new Date(base.getTime() - 3 * 86400_000).toISOString();
    const hi = new Date(base.getTime() + 3 * 86400_000).toISOString();
    const { data: vuelos, error } = await this.supabase.service
      .from('vuelo')
      .select(
        'id, folio, fecha_vuelo, piloto_id, copiloto_id, apoyo_id, estado, aeronave_id, aeronave:aeronave_id(matricula), escalas:escala(orden, origen_iata, destino_iata, piloto_id, copiloto_id), apoyos:vuelo_apoyo(usuario_id)',
      )
      .eq('es_externo', false)
      .gte('fecha_vuelo', lo)
      .lte('fecha_vuelo', hi);
    if (error) throw new Error(error.message);

    const participo = (v: Record<string, unknown>): boolean => {
      // El APOYO va en el vuelo (maletas, facturas, cobros, gastos): sus
      // gastos se sugieren igual que los del piloto/copiloto.
      if (
        v.piloto_id === capturo ||
        v.copiloto_id === capturo ||
        v.apoyo_id === capturo
      )
        return true;
      // 29-ago: apoyos 0..N (vuelo o tramo) y copiloto por tramo.
      const apoyos =
        (v.apoyos as Array<{ usuario_id?: string | null }> | null) ?? [];
      if (apoyos.some((a) => a.usuario_id === capturo)) return true;
      const escalas =
        (v.escalas as Array<Record<string, unknown>> | null) ?? [];
      return escalas.some(
        (e) => e.piloto_id === capturo || e.copiloto_id === capturo,
      );
    };
    const rutaDe = (v: Record<string, unknown>): string | null => {
      const escalas = [
        ...((v.escalas as Array<Record<string, unknown>> | null) ?? []),
      ].sort((a, b) => Number(a.orden) - Number(b.orden));
      if (escalas.length === 0) return null;
      return [
        escalas[0].origen_iata as string,
        ...escalas.map((e) => e.destino_iata as string),
      ].join(' → ');
    };
    const matriculaDe = (v: Record<string, unknown>): string | null => {
      const a = v.aeronave as
        | { matricula?: string }
        | { matricula?: string }[]
        | null;
      if (Array.isArray(a)) return a[0]?.matricula ?? null;
      return a?.matricula ?? null;
    };

    const candidatos = ((vuelos ?? []) as Array<Record<string, unknown>>)
      .filter(participo)
      .map((v) => ({
        vuelo_id: v.id as string,
        folio: (v.folio as number | null) ?? null,
        fecha_vuelo: (v.fecha_vuelo as string | null) ?? null,
        aeronave_id: (v.aeronave_id as string | null) ?? null,
        matricula: matriculaDe(v),
        ruta: rutaDe(v),
        estado: (v.estado as string | null) ?? null,
      }));

    if (candidatos.length === 0) {
      return sinMatch(
        'El piloto no tiene vuelos en ±3 días de la fecha del gasto: asignar a mano.',
      );
    }

    // Regla fuerte: exactamente UN vuelo del capturista el MISMO día (Cancún).
    const diaCancun = (iso: string | null) =>
      iso
        ? new Intl.DateTimeFormat('en-CA', {
            timeZone: 'America/Cancun',
          }).format(new Date(iso))
        : null;
    const mismoDia = candidatos.filter(
      (c) => diaCancun(c.fecha_vuelo) === fecha,
    );
    // Un CANCELADO del mismo día (p. ej. el original de un cambio de avión,
    // que conserva fecha y piloto) NO compite con el vuelo vivo: gana el
    // vivo; el cancelado solo se sugiere cuando es el único del día (sus
    // gastos sí cuentan en el balance) y sigue en `candidatos` para elegirlo
    // a mano.
    const vivosDia = mismoDia.filter((c) => c.estado !== 'CANCELADO');
    if (vivosDia.length === 1) {
      return {
        sugerido: vivosDia[0],
        confianza: 0.95,
        razon: 'Único vuelo (no cancelado) del piloto ese día.',
        fuente: 'regla' as const,
        candidatos,
      };
    }
    if (vivosDia.length === 0 && mismoDia.length === 1) {
      return {
        sugerido: mismoDia[0],
        confianza: 0.8,
        razon:
          'Único vuelo del piloto ese día (CANCELADO: el gasto cuenta igual en su balance).',
        fuente: 'regla' as const,
        candidatos,
      };
    }

    // Ambiguo: Claude elige entre los candidatos (best-effort).
    const { data: piloto } = await this.supabase.service
      .from('usuario')
      .select('nombre')
      .eq('id', capturo)
      .maybeSingle();
    const ia = await this.pyservices.sugerirGastoVuelo({
      gasto: {
        fecha,
        monto: gasto.monto == null ? null : Number(gasto.monto),
        moneda: (gasto.moneda as string | null) ?? null,
        categoria: (gasto.categoria as string | null) ?? null,
        notas: (gasto.notas as string | null) ?? null,
        lugar: (gasto.lugar as string | null) ?? null,
        piloto_nombre: (piloto?.nombre as string | null) ?? null,
      },
      candidatos: candidatos.map((c) => ({
        vuelo_id: c.vuelo_id,
        folio: c.folio,
        fecha_vuelo: c.fecha_vuelo,
        matricula: c.matricula,
        ruta: c.ruta,
        estado: c.estado,
      })),
    });
    // Consumo IA: el barrido sugerirAsignaciones hereda este registro.
    if (ia) {
      this.iaUso.registrar('GASTO_VUELO_SUGERIR', ia.uso_ia, {
        contexto: { gasto_id: gastoId },
      });
    }
    if (!ia) {
      return {
        sugerido: null,
        confianza: 0,
        razon:
          'Hay varios vuelos posibles y el asistente IA no está disponible: elige entre los candidatos.',
        fuente: 'regla' as const,
        candidatos,
      };
    }
    const pick =
      candidatos.find((c) => c.vuelo_id === ia.vuelo_id_sugerido) ?? null;
    return {
      sugerido: pick,
      confianza: pick ? ia.confianza : 0,
      razon:
        ia.razon ||
        (pick ? 'Match propuesto por IA.' : 'Sin coincidencias claras.'),
      fuente: 'ia' as const,
      candidatos,
    };
  }

  /**
   * Barrido de la BANDEJA completa: corre sugerirAsignacion para cada gasto
   * sin avión (máx 15, en tandas de 5 para no saturar la IA) y devuelve la
   * lista gasto→sugerencia. La oficina revisa y aplica en lote — nunca se
   * asigna solo (la IA propone, el humano confirma).
   */
  async sugerirAsignaciones() {
    // INICIO OFICIAL (invariante 86): mismo universo que la bandeja — no
    // gasta créditos de IA en gastos anteriores al inicio.
    const inicio = await inicioOficialDe(this.configuracion);
    let q = this.supabase.service
      .from('gasto')
      .select(
        'id, fecha_gasto, monto, moneda, categoria, notas, captura:usuario!usuario_captura_id(nombre)',
      );
    if (inicio) q = q.gte('fecha_gasto', inicio);
    // Mismo universo que la bandeja (invariante 90): un pago de AFAC marcado
    // no es pendiente de avión (≡ esPagoAfac, trigger de la BD).
    if (await afacRealDisponible(this.supabase.service)) {
      q = q.eq('es_pago_afac', false);
    }
    const { data, error } = await q
      .is('aeronave_id', null)
      .neq(COLUMNA_UNIDAD_NEGOCIO, UNIDAD_TIENDA)
      // Mismo universo que la bandeja (fuente única
      // `CATEGORIAS_GASTO_SIN_AVION`): PERSONAL_DUENO jamás tendrá vuelo y
      // las de EMPRESA ya no son de ningún avión — sugerirles uno quemaría
      // llamadas de IA en un imposible. Sin el literal
      // COMISION_VENDEDOR_AVION: restricción de PostgREST (invariante 61).
      .not('categoria', 'in', `(${CATEGORIAS_GASTO_SIN_AVION.join(',')})`)
      .order('fecha_gasto', { ascending: false })
      .limit(15);
    if (error) throw new Error(error.message);
    // Mismo universo que la bandeja (simetría); los repartidos manualmente
    // (gasto_reparto) tampoco reciben sugerencia de vuelo.
    const repartosSug = await fetchRepartos(
      this.supabase.service,
      ((data ?? []) as Array<{ id: string }>).map((g) => g.id),
    );
    const pendientes = ((data ?? []) as Array<Record<string, unknown>>).filter(
      (g) => !repartosSug.has(g.id as string),
    );

    const resumen = (g: Record<string, unknown>) => {
      const cap = g.captura as
        | { nombre?: string }
        | { nombre?: string }[]
        | null;
      const nombre = Array.isArray(cap) ? cap[0]?.nombre : cap?.nombre;
      return {
        id: g.id as string,
        fecha_gasto: (g.fecha_gasto as string | null) ?? null,
        monto: g.monto == null ? null : Number(g.monto),
        moneda: (g.moneda as string | null) ?? null,
        categoria: (g.categoria as string | null) ?? null,
        capturo_nombre: nombre ?? null,
      };
    };

    const resultados: Array<Record<string, unknown>> = [];
    const CONCURRENCIA = 5;
    for (let i = 0; i < pendientes.length; i += CONCURRENCIA) {
      const lote = pendientes.slice(i, i + CONCURRENCIA);
      const parciales = await Promise.all(
        lote.map(async (g) => {
          try {
            const sug = await this.sugerirAsignacion(g.id as string);
            return { gasto: resumen(g), ...sug };
          } catch {
            return {
              gasto: resumen(g),
              sugerido: null,
              confianza: 0,
              razon: 'No se pudo evaluar este gasto.',
              fuente: 'regla' as const,
              candidatos: [],
            };
          }
        }),
      );
      resultados.push(...parciales);
    }
    return { total_pendientes: pendientes.length, resultados };
  }

  /**
   * URLs firmadas para fotos de recibos en el bucket privado gasto-fotos.
   * Default 8 h (`SEGUNDOS_URL_MINIATURA`, 1-oct-2026): alimenta las
   * miniaturas del panel, que la oficina deja abiertas toda la jornada — con
   * 1 h la foto salía rota al vencer. Las lecturas de la IA piden
   * `SEGUNDOS_URL_PUNTUAL` (1 h): la URL se le entrega a un tercero.
   */
  async signPhotos(
    paths: string[],
    segundos: number = SEGUNDOS_URL_MINIATURA,
  ): Promise<Record<string, string>> {
    const clean = [...new Set(paths.filter(Boolean))];
    if (clean.length === 0) return {};
    const { data } = await this.supabase.service.storage
      .from('gasto-fotos')
      .createSignedUrls(clean, segundos);
    const map: Record<string, string> = {};
    for (const it of data ?? []) {
      if (it.signedUrl && it.path) map[it.path] = it.signedUrl;
    }
    return map;
  }

  // ===== Gastos de pista (cuotas de aeródromo, p.ej. VIP SAESA) =====
  //
  // El sistema ya sabe qué avión aterrizó dónde y cuándo (escalas). En vez de
  // capturar desde cero, se PROPONE un gasto por aterrizaje fuera de CUN con
  // el monto del tarifario; la oficina solo confirma (mínimo trabajo, doc 5.2).
  // La factura del proveedor llega días después y se amarra a estos gastos.

  /** Fecha Cancún (UTC-5 fija, sin DST) de un timestamp ISO. */
  private cancunDate(iso: string): string {
    return new Date(new Date(iso).getTime() - 5 * 3600 * 1000)
      .toISOString()
      .slice(0, 10);
  }

  /**
   * Aterrizajes del periodo (escalas con destino ≠ CUN) que aún NO tienen
   * gasto de pista, con el monto sugerido del tarifario aeródromo×modelo.
   */
  async pistasPendientes(desdeQ: string, hasta: string) {
    // INICIO OFICIAL (invariante 86): un periodo anterior ⇒ vacío.
    const piso = rangoConPiso(
      { desde: desdeQ, hasta },
      await inicioOficialDe(this.configuracion),
    );
    if (piso.vacio) return { data: [] };
    const desde = piso.desde ?? desdeQ;
    const d1 = `${desde}T00:00:00-05:00`;
    const d2 = `${hasta}T23:59:59-05:00`;
    const { data: escalas, error } = await this.supabase.service
      .from('escala')
      .select(
        'id, vuelo_id, orden, origen_iata, destino_iata, hora_llegada, fecha_salida_plan, aeronave_id, aeronave:aeronave!aeronave_id(id, matricula, modelo), vuelo:vuelo!vuelo_id(id, folio, estado, es_externo, aeronave_id, aeronave:aeronave!aeronave_id(id, matricula, modelo))',
      )
      .neq('destino_iata', 'CUN')
      // Un tramo cancelado no aterrizó: no pre-provisiona cuota de pista.
      .is('cancelada_at', null)
      .or(
        `and(hora_llegada.gte.${d1},hora_llegada.lte.${d2}),and(hora_llegada.is.null,fecha_salida_plan.gte.${d1},fecha_salida_plan.lte.${d2})`,
      )
      .order('fecha_salida_plan', { ascending: true });
    if (error) throw new Error(error.message);

    type EscalaRow = {
      id: string;
      vuelo_id: string;
      orden: number;
      origen_iata: string;
      destino_iata: string;
      hora_llegada: string | null;
      fecha_salida_plan: string | null;
      aeronave: { id: string; matricula: string; modelo: string } | null;
      vuelo: {
        id: string;
        folio: string | null;
        estado: string;
        es_externo: boolean | null;
        aeronave: { id: string; matricula: string; modelo: string } | null;
      } | null;
    };
    // Vuelos de OPERADOR EXTERNO fuera: sus cuotas de pista las paga el
    // operador (VuelaTour solo paga el costo pactado del vuelo). Vuelos
    // CANCELADOS también fuera A PROPÓSITO (28-ago): esto es PRE-PROVISIÓN
    // — un cancelado no debe proponer pistas; si de verdad aterrizó (voló a
    // recoger), la pista se captura como gasto normal ligado al vuelo.
    const filas = ((escalas ?? []) as unknown as EscalaRow[]).filter(
      (e) =>
        e.vuelo &&
        e.vuelo.estado !== 'CANCELADO' &&
        e.vuelo.es_externo !== true,
    );
    if (filas.length === 0) return { data: [] };

    // Escalas que ya tienen gasto de pista (no proponer doble).
    const { data: existentes, error: gErr } = await this.supabase.service
      .from('gasto')
      .select('escala_id, categoria')
      .in(
        'escala_id',
        filas.map((e) => e.id),
      );
    if (gErr) throw new Error(gErr.message);
    const conGasto = new Set(
      (existentes ?? [])
        .filter(
          (g) => g.categoria === 'OPERACIONES' || g.categoria === 'ATERRIZAJE',
        )
        .map((g) => g.escala_id as string),
    );

    const tarifas = await this.listTarifasAerodromo();

    const data = filas
      .filter((e) => !conGasto.has(e.id))
      .map((e) => {
        const aeronave = e.aeronave ?? e.vuelo?.aeronave ?? null;
        const tarifa = this.matchTarifa(
          tarifas,
          e.destino_iata,
          aeronave?.modelo,
        );
        const fechaIso = e.hora_llegada ?? e.fecha_salida_plan;
        return {
          escala_id: e.id,
          vuelo_id: e.vuelo_id,
          folio: e.vuelo?.folio ?? null,
          orden: e.orden,
          tramo: `${e.origen_iata}→${e.destino_iata}`,
          destino_iata: e.destino_iata,
          fecha: fechaIso,
          fecha_gasto: fechaIso ? this.cancunDate(fechaIso) : null,
          aeronave_id: aeronave?.id ?? null,
          matricula: aeronave?.matricula ?? null,
          modelo: aeronave?.modelo ?? null,
          monto_sugerido: tarifa ? Number(tarifa.monto) : null,
          moneda: tarifa?.moneda ?? 'MXN',
          tarifa_variable: tarifa?.variable ?? false,
        };
      });
    return { data };
  }

  /** Mejor tarifa: iata+modelo > iata > modelo > nada. Modelo por contains. */
  private matchTarifa(
    tarifas: Array<Record<string, unknown>>,
    iata: string,
    modelo?: string | null,
  ) {
    const m = (modelo ?? '').toLowerCase();
    const matchModelo = (t: Record<string, unknown>) =>
      t.modelo != null && m.includes(String(t.modelo).toLowerCase());
    const matchIata = (t: Record<string, unknown>) =>
      t.codigo_iata != null &&
      String(t.codigo_iata).toUpperCase() === iata.toUpperCase();
    const activas = tarifas.filter((t) => t.activo !== false);
    return (
      activas.find((t) => matchIata(t) && matchModelo(t)) ??
      activas.find((t) => matchIata(t) && t.modelo == null) ??
      activas.find((t) => t.codigo_iata == null && matchModelo(t)) ??
      null
    );
  }

  /**
   * Crea los gastos de pista confirmados por la oficina: origen SISTEMA,
   * ligados a su escala/vuelo, SIN_COMPROBANTE hasta que llegue la factura.
   */
  async generarPistas(dto: GenerarPistasDto, userId: string) {
    // Proveedor VIP SAESA por default si existe en el catálogo.
    const { data: prov } = await this.supabase.service
      .from('proveedor')
      .select('id')
      .ilike('nombre', '%saesa%')
      .limit(1)
      .maybeSingle();

    const resultados: Array<{
      escala_id: string;
      ok: boolean;
      gasto_id?: string;
      error?: string;
    }> = [];
    // GASTOS POR PAGAR (invariante 93, revisión P11): un aterrizaje FUTURO
    // (esto es PRE-PROVISIÓN) es una cuota que nadie ha pagado: nace «por
    // pagar», como cualquier alta con fecha > hoy (`porPagarFinal`). La
    // sonda se consulta solo si algún renglón es futuro (null = sin sondear).
    const hoyPistas = hoyCancun();
    let conPorPagar: boolean | null = null;
    // Fecha de pago del lote (2-nov-2026, invariante 114): sustituye a la
    // fecha del aterrizaje como fecha_gasto (la fecha del gasto es la del
    // pago, invariante 93); futura ⇒ por pagar por la misma regla de abajo.
    const fechaPago = dto.fecha_pago ?? null;
    for (const item of dto.items) {
      const { data: esc } = await this.supabase.service
        .from('escala')
        .select(
          'id, vuelo_id, destino_iata, hora_llegada, fecha_salida_plan, aeronave_id, vuelo:vuelo!vuelo_id(aeronave_id)',
        )
        .eq('id', item.escala_id)
        .maybeSingle();
      if (!esc) {
        resultados.push({
          escala_id: item.escala_id,
          ok: false,
          error: 'Escala no encontrada',
        });
        continue;
      }
      // Whitelist: una "pista" solo puede ser OPERACIONES o ATERRIZAJE.
      // El DTO acepta todo el enum y este insert va DIRECTO a la tabla (no
      // pasa por create()): sin esta guarda, un PERSONAL_DUENO o INDIRECTO
      // ligado a escala/vuelo/avión contaminaría balance y reparto en
      // silencio (verificación adversarial 26-ago).
      const categoria = item.categoria ?? 'OPERACIONES';
      if (
        categoria !== CategoriaGasto.OPERACIONES &&
        categoria !== CategoriaGasto.ATERRIZAJE
      ) {
        resultados.push({
          escala_id: item.escala_id,
          ok: false,
          error: `Categoría ${etiquetaCategoriaGasto(categoria)} no aplica a gastos de pista`,
        });
        continue;
      }
      const { data: dup } = await this.supabase.service
        .from('gasto')
        .select('id')
        .eq('escala_id', item.escala_id)
        .eq('categoria', categoria)
        .limit(1);
      if (dup && dup.length > 0) {
        resultados.push({
          escala_id: item.escala_id,
          ok: false,
          error: `Ya existe un gasto de ${etiquetaCategoriaGasto(categoria)} para ese aterrizaje`,
        });
        continue;
      }
      const vuelo = esc.vuelo as unknown as {
        aeronave_id: string | null;
      } | null;
      const fechaIso = (esc.hora_llegada ?? esc.fecha_salida_plan) as
        | string
        | null;
      const fechaGastoPista =
        fechaPago ??
        (fechaIso
          ? this.cancunDate(fechaIso)
          : this.cancunDate(new Date().toISOString()));
      let porPagarPista = false;
      if (fechaGastoPista > hoyPistas) {
        conPorPagar ??= await porPagarDisponible(this.supabase.service);
        if (conPorPagar) {
          const d = porPagarFinal({
            fechaFinal: fechaGastoPista,
            hoy: hoyPistas,
          });
          porPagarPista = d.ok && d.por_pagar;
        }
      }
      // CIERRE DE MES (revisión 16-oct-2026, invariante 89): este INSERT va
      // DIRECTO a la tabla (no pasa por create()) ⇒ el candado MES_CERRADO
      // se evalúa aquí, por renglón (eje VUELO: mes contable del vuelo).
      try {
        await assertGastoEnMesAbierto(this.supabase.service, [
          {
            categoria,
            fecha_gasto: fechaGastoPista,
            monto: item.monto,
            vuelo_id: (esc.vuelo_id as string | null) ?? null,
            escala_id: esc.id as string,
            aeronave_id:
              (esc.aeronave_id as string | null) ?? vuelo?.aeronave_id ?? null,
          },
        ]);
      } catch (e) {
        if (!(e instanceof ConflictException)) throw e;
        resultados.push({
          escala_id: item.escala_id,
          ok: false,
          error: e.message,
        });
        continue;
      }
      const { data: gasto, error } = await this.supabase.service
        .from('gasto')
        .insert({
          usuario_captura_id: userId,
          origen: 'SISTEMA',
          categoria,
          monto: item.monto,
          moneda: item.moneda ?? 'MXN',
          fecha_gasto: fechaGastoPista,
          medio_pago: item.medio_pago ?? 'TRANSFERENCIA',
          vuelo_id: esc.vuelo_id,
          escala_id: esc.id,
          // Avión del TRAMO con herencia (regla B 28-ago, misma prioridad
          // que create()/`avionDelGasto`): la pista la pagó el avión que
          // aterrizó, no el principal del vuelo.
          aeronave_id:
            (esc.aeronave_id as string | null) ?? vuelo?.aeronave_id ?? null,
          proveedor_id: item.proveedor_id ?? prov?.id ?? null,
          lugar: esc.destino_iata,
          estatus_comprobante: 'SIN_COMPROBANTE',
          // Por pagar (invariante 93): la llave SOLO viaja en `true` (con la
          // migración); una cuota de hoy o de antes deja el default.
          ...(porPagarPista ? { por_pagar: true } : {}),
          // La factura del lote (si se capturó) va en la PRIMERA línea de
          // las notas: una factura ↔ varios gastos (invariante 114).
          notas: notasConFactura(
            dto.factura_folio,
            item.notas ?? `Cuota de aterrizaje ${esc.destino_iata as string}`,
          ),
          // Gasto fabricado por oficina: capturado = ahora (sin DEFAULT en BD).
          capturado_en: capturadoAhora(),
          created_by: userId,
          updated_by: userId,
        })
        .select('id')
        .maybeSingle();
      if (error || !gasto) {
        resultados.push({
          escala_id: item.escala_id,
          ok: false,
          error: error?.message ?? 'No se pudo crear el gasto',
        });
        continue;
      }
      resultados.push({
        escala_id: item.escala_id,
        ok: true,
        gasto_id: gasto.id as string,
      });
    }
    return { creados: resultados.filter((r) => r.ok).length, resultados };
  }

  // ===== Tarifario de aeródromos =====

  async listTarifasAerodromo() {
    const { data, error } = await this.supabase.service
      .from('tarifa_aerodromo')
      .select('id, codigo_iata, modelo, monto, moneda, variable, activo, notas')
      .order('codigo_iata', { ascending: true, nullsFirst: false })
      .order('modelo', { ascending: true });
    if (error) throw new Error(error.message);
    return (data ?? []) as Array<Record<string, unknown>>;
  }

  async createTarifaAerodromo(dto: CreateTarifaAerodromoDto, userId: string) {
    const { data, error } = await this.supabase.service
      .from('tarifa_aerodromo')
      .insert({
        codigo_iata: dto.codigo_iata?.toUpperCase() || null,
        modelo: dto.modelo || null,
        monto: dto.monto,
        moneda: dto.moneda ?? 'MXN',
        variable: dto.variable ?? false,
        activo: dto.activo ?? true,
        notas: dto.notas,
        created_by: userId,
        updated_by: userId,
      })
      .select('id, codigo_iata, modelo, monto, moneda, variable, activo, notas')
      .maybeSingle();
    if (error) {
      if (error.code === '23505')
        throw new ConflictException(
          'Ya existe una tarifa para ese aeródromo/modelo.',
        );
      throw new Error(error.message);
    }
    return data!;
  }

  async updateTarifaAerodromo(
    id: string,
    dto: UpdateTarifaAerodromoDto,
    userId: string,
  ) {
    const patch: Record<string, unknown> = {
      updated_by: userId,
      updated_at: new Date().toISOString(),
    };
    if (dto.codigo_iata !== undefined)
      patch.codigo_iata = dto.codigo_iata?.toUpperCase() || null;
    if (dto.modelo !== undefined) patch.modelo = dto.modelo || null;
    if (dto.monto !== undefined) patch.monto = dto.monto;
    if (dto.moneda !== undefined) patch.moneda = dto.moneda;
    if (dto.variable !== undefined) patch.variable = dto.variable;
    if (dto.activo !== undefined) patch.activo = dto.activo;
    if (dto.notas !== undefined) patch.notas = dto.notas;
    const { data, error } = await this.supabase.service
      .from('tarifa_aerodromo')
      .update(patch)
      .eq('id', id)
      .select('id, codigo_iata, modelo, monto, moneda, variable, activo, notas')
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw new NotFoundException(`Tarifa ${id} not found`);
    return data;
  }

  async removeTarifaAerodromo(id: string) {
    const { error } = await this.supabase.service
      .from('tarifa_aerodromo')
      .delete()
      .eq('id', id);
    if (error) throw new Error(error.message);
    return { ok: true };
  }

  /** Visto bueno de administración a un gasto prellenado con IA (app). */
  async darVistoBueno(id: string, userId: string) {
    const { data, error } = await this.supabase.service
      .from('gasto')
      .update({
        requiere_visto_bueno: false,
        visto_bueno_por: userId,
        visto_bueno_at: new Date().toISOString(),
        updated_by: userId,
      })
      .eq('id', id)
      .select(await this.listCols())
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw new NotFoundException(`Gasto ${id} not found`);
    return conEstadoPago(data, hoyCancun());
  }

  /**
   * Alta de un gasto (app y panel; la carga masiva de combustibles también
   * pasa por aquí).
   *
   * AVIÓN DEL GASTO — regla del cliente 28-ago-2026 (vuelos multi-avión):
   * "los gastos van al avión que realizó el tramo al que están enlazados".
   * `gasto.aeronave_id` se sella con esta prioridad, la MISMA que leen
   * balance/reparto/Libro Dinero vía `avionDelGasto`
   * (`common/participacion-aeronave.util`):
   *   1. avión explícito del DTO (se respeta; si difiere del avión del tramo
   *      se deja aviso ⚠ en notas, sin bloquear — los lectores cuentan el
   *      gasto al avión del TRAMO);
   *   2. avión del TRAMO (`escala.aeronave_id ?? vuelo.aeronave_id`, herencia
   *      de todo el sistema) cuando el gasto trae `escala_id`;
   *   3. avión del VUELO cuando solo trae `vuelo_id`.
   * Un `escala_id` sin `vuelo_id` sella también el vuelo del tramo; un
   * tramo de OTRO vuelo se rechaza. Los demás caminos que sellan avión desde
   * un vuelo (`generarPistas`, `update` al ligar vuelo/tramo) aplican la
   * misma herencia por tramo.
   */
  /**
   * Alta de gasto. Con `dto.inventario` (solo REFACCION, invariante 57) la
   * pieza entra a Inventario/Tienda: se valida ANTES de tocar la BD, el gasto
   * se crea SIN avión/vuelo (el avión recibe el cargo de bodega por la
   * SALIDA; con `aeronave_id` en el gasto de compra se contaría dos veces) y
   * luego se encadena compra → recibir → precio de venta → salida. El gasto
   * YA creado nunca se borra: cada etapa que falle se DICE en
   * `inventario.avisos` (candados de dinero, el patrón del reparto).
   *
   * **`inventario` está DEPRECADO desde el 21-oct-2026 (invariante 101)**: el
   * panel ya no lo manda (una refacción se da de alta como un gasto normal
   * y la bodega se alimenta desde Compras: «Registrar gasto» / «Vincular
   * gasto ya registrado» / «Entrada desde un gasto»). Se acepta por
   * compatibilidad con clientes previos; la app móvil nunca lo usó.
   *
   * `opts.compra` (INTERNO, invariante 101): el gasto nace ya ligado a esa
   * compra con ese rol, en el MISMO INSERT (`compra_id` + `compra_rol`).
   */
  async create(
    dto: CreateGastoDto,
    userId: string,
    rol?: Rol,
    opts?: { notificar?: boolean; compra?: CompraDelGasto },
  ) {
    // VARIOS CARGOS → UN GASTO, «Créalo por la suma» (14-oct-2026, API
    // 0.0.77, invariante 76): con la llave, el alta y la liga con los cargos
    // van JUNTAS (o no queda nada). `null` = ausente.
    const cargosIds = dto.conciliar_con_movimientos;
    delete dto.conciliar_con_movimientos;
    if (cargosIds != null) {
      return this.crearConCargos(dto, cargosIds, userId, rol);
    }
    const inv = dto.inventario;
    if (!inv) return this.crearGasto(dto, userId, rol, opts);
    delete dto.inventario;
    // GASTOS POR PAGAR (invariante 93, revisión P12): con la migración, una
    // refacción con fecha futura queda «por pagar» y NO entra a
    // Inventario/Tienda (400 INVENTARIO_FECHA_FUTURA antes de tocar nada):
    // compra, ENTRADA, SALIDA y cargo de bodega nacerían con la fecha del
    // PAGO. La sonda solo se consulta si la fecha es futura.
    const hoyAlta = hoyCancun();
    const fechaFutura = String(dto.fecha_gasto ?? '').slice(0, 10) > hoyAlta;
    const hoyInventario =
      fechaFutura && (await porPagarDisponible(this.supabase.service))
        ? hoyAlta
        : null;
    const invalido = errorRefaccionInventario(dto, inv, hoyInventario);
    if (invalido) {
      throw new BadRequestException({
        message: invalido.message,
        error: invalido.code,
      });
    }
    const tc = await this.tcParaRefaccion(dto);
    const ctx = {
      aeronaveId: dto.aeronave_id ?? null,
      tc,
      monto: Number(dto.monto),
      moneda:
        String(dto.moneda) === 'MXN' ? ('MXN' as const) : ('USD' as const),
      fecha: dto.fecha_gasto,
    };
    delete dto.aeronave_id;
    delete dto.vuelo_id;
    delete dto.escala_id;
    const gasto = (await this.crearGasto(dto, userId, rol, opts)) as Record<
      string,
      unknown
    >;
    // Replay idempotente (client_request_id): el gasto ya existía y ya tiene
    // su compra; no se arma otra.
    if (gasto.compra_id) return { ...gasto, inventario: null };
    const r = await this.entrarRefaccionAInventario(gasto, inv, ctx, userId);
    return { ...(r.gasto ?? gasto), inventario: r.inventario };
  }

  /** T.C. con el que se valoriza la entrada: el del gasto; en pesos sin él, el oficial del día (400 si tampoco). */
  private async tcParaRefaccion(dto: CreateGastoDto): Promise<number | null> {
    const propio =
      dto.tc_gasto != null && Number(dto.tc_gasto) > 0
        ? Number(dto.tc_gasto)
        : null;
    if (propio != null) return propio;
    if (String(dto.moneda) !== 'MXN') return null;
    const oficial = await this.inventory
      ?.tcOficialDe(dto.fecha_gasto)
      .catch(() => null);
    const tc =
      oficial?.tc != null && Number(oficial.tc) > 0 ? Number(oficial.tc) : null;
    if (tc == null) {
      throw new BadRequestException({
        message: MENSAJE_TC_REQUERIDO,
        error: CODIGO_INVENTARIO.TC_REQUERIDO,
      });
    }
    return tc;
  }

  /**
   * Compra → recibir (ENTRADA; ítem nuevo si no existía) → precio de venta en
   * la ficha → SALIDA al avión (su cargo de bodega). Cada etapa que falla se
   * anota y lo hecho antes se conserva: el operador termina desde
   * Inventario/Tienda.
   */
  private async entrarRefaccionAInventario(
    gasto: Record<string, unknown>,
    inv: RefaccionInventarioDto,
    ctx: {
      aeronaveId: string | null;
      tc: number | null;
      monto: number;
      moneda: 'MXN' | 'USD';
      fecha: string;
    },
    userId: string,
  ): Promise<{
    gasto: Record<string, unknown> | null;
    inventario: RefaccionInventarioResultado;
  }> {
    const res = resultadoVacio();
    const gastoId = gasto.id as string;
    if (!this.compras || !this.inventory) {
      res.error = 'NO_DISPONIBLE';
      res.avisos.push(AVISO_INVENTARIO_NO_DISPONIBLE);
      return { gasto: null, inventario: res };
    }
    // 1. El artículo: existente (su nombre arma la línea) o nuevo.
    let item: ItemRefaccion;
    if (inv.item_id) {
      try {
        const it = await this.inventory.findItem(inv.item_id);
        item = {
          item_id: inv.item_id,
          nombre:
            typeof it.nombre === 'string' && it.nombre
              ? it.nombre
              : 'Refacción',
          numero_parte:
            typeof it.numero_parte === 'string' && it.numero_parte
              ? it.numero_parte
              : undefined,
          categoria:
            typeof it.categoria === 'string' && it.categoria
              ? it.categoria
              : undefined,
        };
      } catch (e) {
        this.logger.warn(
          `gasto ${gastoId}: refacción a inventario sin ítem ${inv.item_id}: ${mensajeDe(e)}`,
        );
        res.error = 'ITEM';
        res.avisos.push(avisoItemNoExiste(inv.item_id));
        return { gasto: null, inventario: res };
      }
    } else {
      item = {
        nombre: (inv.nombre ?? '').trim(),
        numero_parte: inv.numero_parte?.trim() || undefined,
        categoria: inv.categoria?.trim() || undefined,
      };
    }
    // 2. La compra: el gasto es su factura de mercancía (una línea).
    let compra: { id: string; folio?: number | null };
    try {
      compra = await this.compras.create(
        {
          gasto_mercancia_id: gastoId,
          moneda: ctx.moneda,
          ...(ctx.tc != null ? { tc_usd_mxn: ctx.tc } : {}),
          notas: NOTAS_COMPRA_REFACCION,
          lineas: [lineaCompraDeRefaccion(ctx.monto, inv, item)],
        },
        userId,
      );
    } catch (e) {
      this.logger.warn(
        `gasto ${gastoId}: no se creó la compra de la refacción: ${mensajeDe(e)}`,
      );
      res.error = 'COMPRA';
      res.avisos.push(avisoCompraNoCreada(mensajeDe(e)));
      return { gasto: null, inventario: res };
    }
    res.compra_id = compra.id;
    res.compra_folio = compra.folio ?? null;
    // 3. Recibirla: la ENTRADA del cardex (el ítem se crea si no existía).
    let recibida: {
      lineas?: Array<{
        item_id?: string | null;
        inventario_movimiento_id?: string | null;
        nombre?: string | null;
      }>;
    };
    try {
      recibida = await this.compras.recibir(compra.id, userId, true);
    } catch (e) {
      this.logger.warn(
        `gasto ${gastoId}: la compra ${compra.id} no se recibió: ${mensajeDe(e)}`,
      );
      res.error = 'RECIBIR';
      res.avisos.push(avisoCompraNoRecibida(res.compra_folio, mensajeDe(e)));
      return { gasto: await this.releerGasto(gastoId), inventario: res };
    }
    const linea = recibida.lineas?.[0];
    res.item_id = linea?.item_id ?? inv.item_id ?? null;
    res.item_nombre = linea?.nombre ?? item.nombre;
    res.item_creado = !inv.item_id;
    res.entrada_id = linea?.inventario_movimiento_id ?? null;
    // 4. El precio de venta queda en la ficha (esta salida y las siguientes).
    if (res.item_id) {
      try {
        await this.inventory.updateItem(
          res.item_id,
          {
            precio_venta: inv.precio_venta,
            precio_venta_moneda: inv.precio_venta_moneda,
          },
          userId,
        );
        res.precio_venta_guardado = true;
      } catch (e) {
        res.avisos.push(avisoPrecioNoGuardado(mensajeDe(e)));
      }
    }
    // 5. Vendida al avión: SALIDA al precio de venta ⇒ cargo de bodega del avión.
    if (inv.vender_al_avion && ctx.aeronaveId && res.item_id) {
      try {
        const mov = (await this.inventory.createMovimiento(
          res.item_id,
          {
            tipo: TipoMovimientoInventario.SALIDA,
            cantidad: inv.cantidad,
            aeronave_id: ctx.aeronaveId,
            venta_unitaria: inv.precio_venta,
            venta_moneda: inv.precio_venta_moneda,
            fecha_movimiento: ctx.fecha,
            referencia: referenciaSalidaRefaccion(gastoId),
            notas: notasSalidaRefaccion(
              res.item_nombre ?? item.nombre,
              inv.cantidad,
              ctx.fecha,
            ),
          },
          userId,
        )) as {
          id: string;
          gasto_generado?: {
            id?: string;
            monto?: unknown;
            moneda?: unknown;
          } | null;
        };
        res.salida = {
          movimiento_id: mov.id,
          gasto_id: mov.gasto_generado?.id ?? null,
          monto: Number(mov.gasto_generado?.monto ?? 0),
          moneda:
            typeof mov.gasto_generado?.moneda === 'string'
              ? mov.gasto_generado.moneda
              : inv.precio_venta_moneda,
        };
      } catch (e) {
        this.logger.warn(
          `gasto ${gastoId}: la salida al avión no se hizo: ${mensajeDe(e)}`,
        );
        res.error = 'SALIDA';
        res.avisos.push(avisoSalidaNoHecha(res.compra_folio, mensajeDe(e)));
      }
    }
    return { gasto: await this.releerGasto(gastoId), inventario: res };
  }

  /** El gasto fresco tras la cadena (ya con `compra_id`); null si no se pudo leer. */
  private async releerGasto(
    id: string,
  ): Promise<Record<string, unknown> | null> {
    const { data } = await this.supabase.service
      .from('gasto')
      .select(await this.cols())
      .eq('id', id)
      .maybeSingle();
    // Invariante 93: `estado_pago` con la migración (alta por la suma, replay).
    return data ? conEstadoPago(data, hoyCancun()) : null;
  }

  /**
   * ACCESO POR PERSONA (12-nov-2026, invariantes 132 y 133): ¿Dirección le
   * dio a este usuario, en Configuración, el acceso al módulo de ESA
   * categoría? Cada categoría lee SU lista (`acceso_nomina` /
   * `acceso_gastos_personales`): el acceso a Nómina no contesta por los
   * gastos personales ni al revés. SIN caché: los candados de Gastos leen la
   * lista vigente (una baja aplica al instante). Falla CERRADO (lista
   * ilegible o categoría sin lista ⇒ false). Lo usa también el controller.
   */
  tieneAccesoACategoria(
    userId: string | null | undefined,
    categoria: CategoriaConAccesoPorPersona,
  ): Promise<boolean> {
    switch (categoria) {
      case CATEGORIA_NOMINA:
        return this.configuracion.tieneAccesoNomina(userId, {
          usarCache: false,
        });
      case CATEGORIA_GASTOS_PERSONALES:
        return this.configuracion.tieneAccesoGastosPersonales(userId, {
          usarCache: false,
        });
      default: {
        // Una categoría nueva con acceso por persona debe tener su lista
        // aquí: sin ella no compila y, si aun así llegara, no entra nadie.
        const sinLista: never = categoria;
        void sinLista;
        return Promise.resolve(false);
      }
    }
  }

  /**
   * Nómina y gastos personales son solo de Dirección (invariante 122), salvo
   * para quien de Administración tenga el acceso por persona de ESA
   * categoría (invariantes 132 y 133). La lista se consulta solo para
   * Administración + esa categoría.
   */
  private async vetarCategoriaSoloDireccion(
    rol: Rol | undefined,
    userId: string | null | undefined,
    categoria: string | null | undefined,
  ): Promise<void> {
    const vedada = await categoriaVedadaAUsuario(rol, categoria, (cat) =>
      this.tieneAccesoACategoria(userId, cat),
    );
    if (!vedada) return;
    throw new ForbiddenException({
      message: mensajeCategoriaVedada(categoria),
      error: CODIGO_CATEGORIA_SOLO_DIRECCION,
    });
  }

  private async crearGasto(
    dto: CreateGastoDto,
    userId: string,
    rol?: Rol,
    // notificar:false = flujos en lote (carga masiva de combustibles): una
    // carga de 50 filas no debe disparar 50 push a admin.
    opts?: { notificar?: boolean; compra?: CompraDelGasto },
  ) {
    const r = await this.crearGastoInterno(dto, userId, rol, opts ?? {});
    for (const despues of r.despues) despues();
    return r.data;
  }

  /**
   * El alta de un gasto (14-oct-2026: cuerpo de `crearGasto`, SIN cambio de
   * conducta). Devuelve la fila insertada y, en `despues`, lo que el alta
   * hace DESPUÉS del insert en su orden de siempre —aviso de matrícula,
   * aviso de combustible corregido, lectura IA offline, auto-cruce con el
   * banco y aviso «gasto_registrado»— SIN ejecutarlo: `crearGasto` lo corre
   * de inmediato (idéntico a antes) y el alta por la suma
   * (`crearConCargos`, invariante 76) SOLO si la liga con los cargos salió
   * bien. `autoCruce: false` lo quita de la lista (la liga la decide la
   * persona). `replay` = el 23505 de la llave devolvió el gasto YA creado
   * (sin `despues`, como siempre).
   */
  private async crearGastoInterno(
    dto: CreateGastoDto,
    userId: string,
    rol: Rol | undefined,
    // `sinPorPagar` (INTERNO, invariante 93): el alta por la suma de cargos
    // del banco (invariante 76) nunca nace «por pagar»: el cargo ES el pago.
    // `compra` (INTERNO, invariante 101): nace ligado a la compra (mismo INSERT).
    opts: {
      notificar?: boolean;
      autoCruce?: boolean;
      sinPorPagar?: boolean;
      compra?: CompraDelGasto;
    },
  ) {
    // GASTO PROPIO DE LA TIENDA (10-dic-2026, invariante 153): la oficina
    // captura un gasto de «Air Shop» (no de VuelaTour) con
    // `unidad_negocio: 'TIENDA'`. ANTES de tocar la BD: solo quien lleva la
    // tienda (ADMIN/COORDINADOR; Dirección pasa el guard), sin avión, vuelo
    // ni tramo y con una categoría de la tienda. VUELATOUR/ausente = el
    // alta de siempre.
    const esAltaDeTienda = dto.unidad_negocio === UNIDAD_TIENDA;
    delete dto.unidad_negocio;
    if (esAltaDeTienda) {
      if (
        rol !== Rol.ADMIN &&
        rol !== Rol.COORDINADOR &&
        rol !== Rol.DIRECCION
      ) {
        throw new ForbiddenException({
          message: `Solo Administración registra gastos de ${NOMBRE_TIENDA}.`,
          error: 'GASTO_TIENDA_SOLO_OFICINA',
        });
      }
      const motivo = motivoNoEsDeTienda({
        categoria: dto.categoria,
        aeronave_id: dto.aeronave_id,
        vuelo_id: dto.vuelo_id,
        escala_id: dto.escala_id,
        medio_pago: dto.medio_pago,
      });
      if (motivo) {
        throw new BadRequestException({
          message: motivo.message,
          error: motivo.code,
        });
      }
    }
    // El mecánico solo puede cargar combustible (GAS).
    if (rol === Rol.MECANICO && dto.categoria !== 'GAS') {
      throw new BadRequestException(
        'El mecánico solo puede cargar combustible (GAS).',
      );
    }
    // «PAGO DOMICILIADO» SOLO LO REGISTRA LA OFICINA (13-oct-2026,
    // invariante 64): es un cargo automático a la cuenta (suscripción,
    // seguro, servicio) que la oficina ve en el estado de cuenta; ningún rol
    // de campo lo paga. ANTES de tocar la BD (y antes de la regla del
    // visitante, para que el mensaje sea el mismo en los tres roles). SOLO
    // en el alta: la app re-manda el medio vigente al editar un gasto que la
    // oficina ya puso en DOMICILIADO y esa edición no debe rebotar. Desde el
    // 20-oct-2026 (invariante 97) también el «Efectivo de la empresa».
    if (
      (rol === Rol.PILOTO || rol === Rol.MECANICO || rol === Rol.VISITANTE) &&
      dto.medio_pago != null &&
      MEDIOS_SOLO_OFICINA.has(dto.medio_pago)
    ) {
      throw new BadRequestException({
        message: mensajeMedioSoloOficina(dto.medio_pago),
        error: 'MEDIO_SOLO_OFICINA',
      });
    }
    // «OTROS MOVIMIENTOS (VUELATOUR)» SOLO LA REGISTRA LA OFICINA
    // (23-oct-2026, invariante 107): es un egreso del Balance general que
    // decide la oficina; el piloto registra el gasto del vuelo con su
    // categoría. Mismo patrón que el medio: ANTES de tocar la BD y antes de
    // la regla del visitante (el mismo mensaje en los tres roles); SOLO en el
    // alta (la app re-manda la categoría vigente al editar).
    if (
      (rol === Rol.PILOTO || rol === Rol.MECANICO || rol === Rol.VISITANTE) &&
      CATEGORIAS_SOLO_OFICINA.has(dto.categoria)
    ) {
      throw new BadRequestException({
        message: mensajeCategoriaSoloOficina(dto.categoria),
        error: 'CATEGORIA_SOLO_OFICINA',
        details: {
          categoria: dto.categoria,
          categoria_label: etiquetaCategoriaGasto(dto.categoria),
          destino: destinoCategoriaGasto(dto.categoria),
        },
      });
    }
    // «TUA incluida en este gasto» (13-oct-2026, invariante 66) es de
    // OFICINA: un rol de campo la pierde aquí (cinturón del controller),
    // jamás un 400 por un campo que su app no ve.
    if (rol === Rol.PILOTO || rol === Rol.MECANICO || rol === Rol.VISITANTE)
      delete dto.tua_incluida;
    // VISITANTE (27-ago): SOLO gastos de visita — la categoría se fija en
    // VISITA sin fricción (la app ni la muestra) y el medio queda acotado a
    // su fondo (EFECTIVO) o su tarjeta corporativa.
    if (rol === Rol.VISITANTE) {
      dto.categoria = CategoriaGasto.VISITA;
      // Y jamás liga vuelo/avión/escala (su app ni los muestra).
      delete dto.vuelo_id;
      delete dto.aeronave_id;
      delete dto.escala_id;
      if (
        dto.medio_pago !== MedioPago.EFECTIVO &&
        dto.medio_pago !== MedioPago.TARJETA_CORP
      ) {
        throw new BadRequestException(
          'El visitante paga con su fondo (efectivo) o su tarjeta corporativa.',
        );
      }
    }
    // GASTO DE PILOTO **SIN VUELO** (11-sep-2026, pedido de la app): el
    // piloto ya no está obligado a elegir vuelo — pero SOLO en las
    // categorías que no son del vuelo (empresa/indirectos/refacción/
    // servicios, y GAS desde el 11-sep-2026: el piloto carga combustible en
    // BASE igual que el mecánico y la app ofrece "Sin vuelo"; ese GAS sigue
    // exigiendo `aeronave_id` por su candado propio, más abajo).
    // Las «directas del vuelo» + TUAS/PERMISO/
    // PILOTO_EXTERNO sin vuelo caerían en la bandeja de pendientes o, peor,
    // fuera del balance del avión: 400 ESTRUCTURADO `GASTO_REQUIERE_VUELO`
    // (la app lo distingue por `code` y manda a elegir el vuelo). Regla en
    // `categoriaExigeVuelo` (derivada del destino por default, fuente única).
    // Un `escala_id` IMPLICA vuelo (se resuelve más abajo y se valida que
    // pertenezcan al mismo), así que cuenta como "con vuelo". Va ANTES de
    // tocar la BD: el rechazo es del formulario, no de los datos.
    // La OFICINA y el MECÁNICO quedan fuera a propósito (la oficina carga
    // gastos sueltos y los liga después; el mecánico carga GAS en base).
    if (
      rol === Rol.PILOTO &&
      !dto.vuelo_id &&
      !dto.escala_id &&
      categoriaExigeVuelo(dto.categoria)
    ) {
      throw this.errorGastoRequiereVuelo(dto.categoria);
    }
    // COMISIÓN DEL VENDEDOR (28-sep-2026, invariante 31; desde el
    // 13-oct-2026, invariante 61, las DOS categorías: «(VuelaTour)» y
    // «(avión)», por el Set de `categoriaExigeVueloSiempre`): vuelo
    // obligatorio para TODOS los roles — la oficina incluida, que es quien
    // la captura. Sin vuelo no tiene con qué aparearse en «otros
    // movimientos» (ni avión que la cargue) y quedaría fuera de todo libro.
    // Mismo 400 que el del piloto, con la etiqueta de SU categoría, ANTES de
    // tocar la BD (los CHECK `gasto_comision_vendedor_exige_vuelo` y
    // `gasto_comision_vendedor_avion_exige_vuelo` son solo el respaldo).
    if (
      !dto.vuelo_id &&
      !dto.escala_id &&
      categoriaExigeVueloSiempre(dto.categoria)
    ) {
      throw this.errorGastoRequiereVuelo(dto.categoria);
    }
    // Fecha del ticket razonable en capturas de CAMPO (28-ago): la IA leyó
    // "26/08/2025" en un ticket de la visita de 2026 y el gasto quedó un año
    // atrás, invisible en el panel. En vez de guardar en silencio, se rechaza
    // con el dato a la vista para que corrijan el año en la app.
    // GASTOS «POR PAGAR» (19-oct-2026, invariante 93): la sonda SOLO se
    // consulta cuando decide algo (llega la llave, o la fecha queda después
    // del día de captura); sin la migración `true` ⇒ 503 ANTES de tocar la
    // BD y `false` se ignora. `null` = ausente.
    const hoyAlta = hoyCancun();
    const fechaAlta = String(dto.fecha_gasto ?? '').slice(0, 10);
    if (dto.por_pagar === null) delete dto.por_pagar;
    if (opts.sinPorPagar) delete dto.por_pagar;
    const diaCapturaCrudo = diaCapturaApp(dto.capturado_en);
    const conPorPagar =
      !opts.sinPorPagar &&
      (dto.por_pagar !== undefined ||
        fechaAlta > hoyAlta ||
        (diaCapturaCrudo != null && fechaAlta > diaCapturaCrudo))
        ? await porPagarDisponible(this.supabase.service)
        : false;
    if (!conPorPagar && dto.por_pagar !== undefined) {
      if (dto.por_pagar === true) throw errorPorPagarNoDisponible();
      delete dto.por_pagar;
    }
    this.assertFechaRazonable(
      dto.fecha_gasto,
      rol,
      dto.permitir_fecha_antigua === true,
      conPorPagar,
    );
    // Momento REAL de captura (7-sep): lo manda la app al guardar (aunque
    // esté sin señal); panel/masivo/backfill lo dejan = ahora. Se valida
    // ANTES de cualquier consulta (400 claro con el valor a la vista).
    const capturadoEn = resolverCapturadoEn(dto.capturado_en);
    // La bandera que se ESCRIBE (fuente única `porPagarFinal`): fecha > hoy
    // ⇒ por pagar (con `false` explícito ⇒ 400 POR_PAGAR_FECHA_FUTURA); un
    // gasto capturado en la app CON fecha a futuro que llega cuando esa fecha
    // ya pasó sigue por pagar (VENCIDO): jamás se afirma pagado.
    let porPagarAlta = false;
    if (conPorPagar) {
      const d = porPagarFinal({
        fechaFinal: fechaAlta,
        hoy: hoyAlta,
        enviado: dto.por_pagar,
        diaCaptura: diaCancun(capturadoEn),
      });
      if (!d.ok) throw new BadRequestException(d.error);
      porPagarAlta = d.por_pagar;
    }
    delete dto.por_pagar;
    // Regla SEMANAL de captura (1-sep): solo roles de CAMPO — la oficina
    // (vuelos pasados, cargas masivas, cargas históricas) queda exenta, y un
    // permiso temporal `gastos_sin_limite_hasta` vigente también exime.
    await this.assertCapturaEnSemana(dto.fecha_gasto, rol, userId);
    // REGLA B (28-ago): un gasto enlazado a un TRAMO pertenece al avión de
    // ese tramo. Se resuelve UNA vez aquí (vuelo del tramo + avión con
    // herencia) y de aquí salen la herencia y el aviso de discrepancia.
    // Antes que los candados de categoría: un tramo implica vuelo.
    let tramoRef: TramoGastoRef | null = null;
    if (dto.escala_id) {
      tramoRef = await this.resolverTramoGasto(dto.escala_id);
      if (dto.vuelo_id && dto.vuelo_id !== tramoRef.vuelo_id) {
        throw new BadRequestException(
          `El tramo ${tramoRef.tramo} no pertenece al vuelo seleccionado: corrige el vuelo o la escala.`,
        );
      }
      dto.vuelo_id = tramoRef.vuelo_id;
    }
    // Un gasto INDIRECTO es de la operación, NO de un vuelo: ligarlo a uno lo
    // metería al reporte/reparto de ese vuelo y contaminaría sus números.
    if (dto.categoria === CategoriaGasto.INDIRECTO && dto.vuelo_id) {
      throw new BadRequestException(
        'Un gasto INDIRECTO no se liga a un vuelo; usa otra categoría o quita el vuelo.',
      );
    }
    // SOLO DIRECCIÓN (6-nov-2026, invariante 122): Administración no registra
    // nómina ni gastos personales (sus módulos no los ve), salvo con el
    // acceso por persona que da Dirección para ESA categoría (invariantes
    // 132, nómina, y 133, gastos personales).
    await this.vetarCategoriaSoloDireccion(rol, userId, dto.categoria);
    // NOMINA (29-ago): espejo de INDIRECTO — sin vuelo (avión opcional).
    if (dto.categoria === CategoriaGasto.NOMINA && dto.vuelo_id) {
      throw new BadRequestException(
        'Un gasto de NÓMINA no se liga a un vuelo; usa otra categoría o quita el vuelo.',
      );
    }
    // SERVICIOS (29-ago): servicio AL AVIÓN — avión permitido/esperado, pero
    // sin vuelo (no es un gasto de operación de un vuelo concreto).
    if (dto.categoria === CategoriaGasto.SERVICIOS && dto.vuelo_id) {
      throw new BadRequestException(
        'Un gasto de SERVICIOS no se liga a un vuelo (es del avión); quita el vuelo o usa otra categoría.',
      );
    }
    // Un gasto PERSONAL del dueño NO es de la empresa ni de los aviones:
    // con vuelo o avión entraría a reportes/balances y contaminaría dinero
    // de la empresa (candado espejo en update()).
    if (
      dto.categoria === CategoriaGasto.PERSONAL_DUENO &&
      (dto.vuelo_id || dto.aeronave_id || dto.escala_id)
    ) {
      throw new BadRequestException(
        'Un gasto personal del dueño no lleva vuelo, avión ni escala: quítalos o usa otra categoría.',
      );
    }
    // Gasolina de VEHÍCULOS: gasto de la empresa — con avión/vuelo entraría
    // al balance del avión (justo la contaminación que motivó la categoría,
    // caso XB-ANU 27-ago). El avión se asigna, si acaso, con reparto manual.
    if (
      dto.categoria === CategoriaGasto.GASOLINA &&
      (dto.vuelo_id || dto.aeronave_id || dto.escala_id)
    ) {
      throw new BadRequestException(
        'La gasolina de vehículos no lleva vuelo, avión ni escala (para combustible de aviación usa GAS): quítalos o usa otra categoría.',
      );
    }
    // Gastos de VISITA: jamás de un vuelo/avión (mismo patrón).
    if (
      dto.categoria === CategoriaGasto.VISITA &&
      (dto.vuelo_id || dto.aeronave_id || dto.escala_id)
    ) {
      throw new BadRequestException(
        'Un gasto de visita no lleva vuelo, avión ni escala: quítalos o usa otra categoría.',
      );
    }
    // El piloto ya NO ve ni edita desglose en la app (solo el total): el
    // desglose que leyó la IA llega en valor_ia_extraido y aquí se compone
    // para oficina (aplica la regla FBO+IVA).
    let notas = dto.notas;
    const ia = dto.valor_ia_extraido as
      | { conceptos?: Array<{ concepto?: unknown; monto?: unknown }> }
      | undefined;
    const conceptos = (ia?.conceptos ?? [])
      .map((c) => ({
        concepto: String(c.concepto ?? ''),
        monto: Number(c.monto),
      }))
      .filter((c) => c.concepto && Number.isFinite(c.monto) && c.monto > 0);
    // El desglose cuadra contra el TICKET (monto − propina): la propina de
    // terminal no aparece en los renglones impresos. Con la TUA que la IA
    // leyó APARTE (`tua_monto`, 13-oct-2026) un solo renglón que cuadra
    // también se separa (2+ líneas); sin ella, idéntico a siempre.
    const tuaMontoIa = tuaMontoDeIa(dto.valor_ia_extraido);
    const lineas = desgloseGastoLineas(
      conceptos,
      Math.round((dto.monto - (dto.propina ?? 0)) * 100) / 100,
      dto.moneda,
      { tuaMonto: tuaMontoIa },
    );
    if (conceptos.length >= 2 || (tuaMontoIa != null && lineas.length >= 2)) {
      const bloque = `Desglose:\n${lineas.join('\n')}`;
      notas = notas ? `${notas}\n\n${bloque}` : bloque;
    }
    // Distintivo pedido por el cliente: quién sube el gasto (piloto vs oficina).
    let origen: string =
      rol === Rol.PILOTO
        ? 'PILOTO'
        : rol === Rol.MECANICO
          ? 'MECANICO'
          : rol === Rol.VISITANTE
            ? 'VISITANTE'
            : 'OFICINA';
    // Backfill de oficina "como si lo hubiera subido el piloto": la oficina
    // carga gastos de vuelos pasados y deben quedar atribuidos al piloto del
    // vuelo (usuario_captura + origen = PILOTO), pero created_by conserva al
    // admin real (auditoría). Solo ADMIN/COORDINADOR.
    let capturaId = userId;
    let aeronaveId = dto.aeronave_id;
    if (dto.capturar_como_piloto === true) {
      if (!esAdminODireccion(rol) && rol !== Rol.COORDINADOR) {
        throw new BadRequestException(
          'Solo oficina (admin/coordinador) puede registrar un gasto a nombre del piloto.',
        );
      }
      if (!dto.vuelo_id) {
        throw new BadRequestException(
          'Para simular la captura del piloto, selecciona el vuelo.',
        );
      }
      const { data: vuelo } = await this.supabase.service
        .from('vuelo')
        .select('id, folio, piloto_id, aeronave_id')
        .eq('id', dto.vuelo_id)
        .maybeSingle();
      if (!vuelo) {
        throw new BadRequestException('El vuelo seleccionado no existe.');
      }
      if (!vuelo.piloto_id) {
        throw new BadRequestException(
          `El vuelo #${vuelo.folio as number} no tiene piloto asignado; no se puede registrar a su nombre.`,
        );
      }
      capturaId = vuelo.piloto_id as string;
      origen = 'PILOTO';
      // El avión del tramo (o del vuelo) si no se envió, para que el costo
      // caiga en él.
      aeronaveId =
        dto.aeronave_id ??
        tramoRef?.aeronave_id ??
        (vuelo.aeronave_id as string | null) ??
        undefined;
    }
    // Herencia tramo/vuelo→avión al ESCRIBIR (misma regla que la lectura del
    // balance, `avionDelGasto`): el dinero de un gasto ligado a un tramo
    // pertenece al avión que VOLÓ ese tramo (`escala.aeronave_id ??
    // vuelo.aeronave_id`, regla B 28-ago); con solo vuelo, al avión del
    // vuelo. Sin esto, el reparto (que filtra por aeronave_id CRUDO) no lo
    // veía — un gasto con vuelo pero sin avión era invisible para los socios.
    // A PROPÓSITO no hay candado por estado del vuelo (ni aquí ni en
    // update()): un vuelo CANCELADO acepta gastos — incluido GAS — porque
    // el avión pudo volar a recoger y regresar ferry (regla del cliente
    // 28-ago-2026); esos gastos cuentan en balance y reparto.
    if (!aeronaveId && dto.vuelo_id) {
      if (tramoRef) {
        aeronaveId = tramoRef.aeronave_id ?? undefined;
      } else {
        const { data: vueloRef } = await this.supabase.service
          .from('vuelo')
          .select('aeronave_id')
          .eq('id', dto.vuelo_id)
          .maybeSingle();
        aeronaveId = (vueloRef?.aeronave_id as string | null) ?? undefined;
      }
    }
    // Avión EXPLÍCITO distinto al del tramo: se respeta lo que mandó el
    // usuario (puede ser deliberado), pero queda aviso — balance, reparto y
    // Libro Dinero cuentan el gasto al avión del TRAMO (`avionDelGasto`).
    const avisoTramo = await this.avisoAvionDistintoAlTramo(
      dto.aeronave_id,
      tramoRef,
    );
    if (avisoTramo) notas = notas ? `${notas}\n${avisoTramo}` : avisoTramo;
    // El combustible se controla POR AVIÓN (gasto mensual del avión en el
    // balance): una carga sin avión sería invisible para balance y reparto.
    if (dto.categoria === CategoriaGasto.GAS && !aeronaveId) {
      throw new BadRequestException(
        'La carga de combustible necesita el avión: selecciona la aeronave (o un vuelo del cual tomarla).',
      );
    }
    // Terminación de la tarjeta: fuente única `sellarTarjetaTerminacion`
    // (explícita → voucher IA → tarjeta asignada al capturador; null con
    // cualquier medio ≠ TARJETA_CORP, como exige el CHECK gasto_check).
    const tarjetaTerminacion = await this.sellarTarjetaTerminacion({
      medioPago: dto.medio_pago,
      explicita: dto.tarjeta_terminacion,
      valorIa: dto.valor_ia_extraido,
      capturaId,
    });
    // Cuenta de donde salió el pago (invariante 98): solo con transferencia,
    // pago domiciliado o Paywise; con otro medio se ignora.
    const cuentaBancariaId = cuentaParaGuardar(
      dto.medio_pago,
      dto.cuenta_bancaria_id,
      null,
    );
    if (cuentaBancariaId) await this.validarCuentaBancaria(cuentaBancariaId);
    // MEDIO vs comprobante (3-sep, reporte de pilotos): la app ya NO
    // preselecciona EFECTIVO ni deja que la IA pise el medio elegido; el
    // medio es del humano y aquí JAMÁS se reescribe. Si un rol de CAMPO
    // capturó un medio de bolsillo (efectivo/personal) y el comprobante que
    // leyó la IA parece pago con tarjeta/transferencia — o la tarjeta
    // sellada no es la del voucher —, queda ⚠ en notas sin bloquear (mismo
    // patrón que el aviso avión≠tramo). Offline lo hace el enriquecimiento.
    const esCampo =
      rol === Rol.PILOTO || rol === Rol.MECANICO || rol === Rol.VISITANTE;
    if (esCampo) {
      const cruce = cruzarMedioConIa(
        { medio_pago: dto.medio_pago, tarjeta_terminacion: tarjetaTerminacion },
        dto.valor_ia_extraido,
      );
      if (cruce.discrepancia) {
        const linea = `⚠ ${cruce.discrepancia} — revisar`;
        notas = notas ? `${notas}\n${linea}` : linea;
      }
    }

    // VALIDACIÓN DE MATRÍCULA (26-ago, caso ASUR Mérida vuelo #105): si la
    // IA leyó una matrícula en el comprobante y NO es la del avión al que
    // quedó el gasto (elegido o HEREDADO del tramo/vuelo — sin escala, en
    // cambios de avión a media jornada la herencia cuelga el gasto en el
    // avión principal; con escala ya cae en el avión del tramo), se
    // advierte de inmediato: ⚠ en notas + visto bueno pendiente + aviso a
    // oficina. No bloquea: el recibo puede traer una matrícula ajena real.
    let discrepanciaMatricula: string | null = null;
    const matriculaIA = (
      dto.valor_ia_extraido as { matricula?: unknown } | undefined
    )?.matricula;
    const conMatriculaIA =
      typeof matriculaIA === 'string' && !!matriculaIA.trim() && !!aeronaveId;
    // COMBUSTIBLE DEL AVIÓN (5-oct-2026, invariante 43, caso XB-PEV #280):
    // una carga GAS lleva el combustible del avión al que CUENTA el gasto
    // (misma prioridad que `avionDelGasto` en balance, reparto y Libro
    // Dinero): el avión del TRAMO si lo hay; si no, el elegido o heredado
    // del vuelo (`aeronaveId`). Con un avión explícito distinto al del tramo
    // la carga lleva el combustible del TRAMO (el balance la cuenta ahí; el
    // aviso ⚠ avión≠tramo ya lo dice). Se lee en la MISMA consulta de flota
    // que la matrícula, sumando la columna solo si la migración
    // 20261005000001 ya está (sonda única).
    const avionGasId = tramoRef?.aeronave_id ?? aeronaveId;
    const esGasConAvion = dto.categoria === CategoriaGasto.GAS && !!avionGasId;
    let flotaMat: Array<{
      id: string;
      matricula: string;
      combustible?: string | null;
    }> = [];
    const conCombustible =
      esGasConAvion &&
      (await combustibleAeronaveDisponible(this.supabase.service));
    if (conMatriculaIA || conCombustible) {
      const { data } = await this.supabase.service
        .from('aeronave')
        .select(
          conCombustible ? 'id, matricula, combustible' : 'id, matricula',
        );
      // Select dinámico (con o sin la columna): supabase-js no puede tipar
      // la fila, se declara a mano.
      flotaMat = (data ?? []) as unknown as typeof flotaMat;
    }
    if (conMatriculaIA && typeof matriculaIA === 'string') {
      const normMat = (m: string) => m.toUpperCase().replace(/[^A-Z0-9]/g, '');
      const delRecibo = flotaMat.find(
        (a) => normMat(a.matricula) === normMat(matriculaIA),
      );
      if (delRecibo && delRecibo.id !== aeronaveId) {
        const asignada = flotaMat.find((a) => a.id === aeronaveId);
        discrepanciaMatricula = `el comprobante trae la matrícula ${delRecibo.matricula} pero el gasto quedó en ${asignada?.matricula ?? 'otro avión'}`;
        const linea = `⚠ ${discrepanciaMatricula} — revisar`;
        notas = notas ? `${notas}\n${linea}` : linea;
      }
    }
    // Ajuste del combustible al del avión (fuente única
    // `resolverTipoCombustible`): vacío ⇒ se rellena sin nota; distinto ⇒
    // se corrige, nota «⚠ … — revisar», visto bueno y aviso a oficina por el
    // MISMO canal que la matrícula. Cuando el tipo guardado NO es el
    // capturado (corrige o rellena), el renglón de la app «Combustible
    // TURBOSINA · 74 L · …» (de ahí sale el detalle del balance Excel por
    // avión) se reescribe con el código del avión ANTES de anexar la nota;
    // si el tipo capturado se respeta, el renglón no se toca (misma regla
    // que el PATCH, `ajustarCombustiblePatch`). Sin la columna (migración
    // pendiente) o sin el avión en la lectura, se guarda tal cual.
    let tipoCombustible: string | undefined = dto.tipo_combustible;
    let combustibleCorregido: {
      resultado: ResultadoTipoCombustible;
      matricula: string | null;
    } | null = null;
    if (conCombustible) {
      const avionGas = flotaMat.find((a) => a.id === avionGasId);
      const resultado = resolverTipoCombustible({
        capturado: dto.tipo_combustible,
        delAvion: avionGas?.combustible,
        matricula: avionGas?.matricula ?? null,
      });
      tipoCombustible = resultado.tipo ?? undefined;
      if (resultado.corregido || resultado.rellenado) {
        notas = reescribirLineaCombustible(notas, resultado.tipo);
      }
      if (resultado.corregido && resultado.nota) {
        notas = anexarLineaUnica(notas, resultado.nota);
        combustibleCorregido = {
          resultado,
          matricula: avionGas?.matricula ?? null,
        };
      }
    }
    // Propina: sub-parte informativa del monto (monto = ticket + propina, es
    // lo que se concilia contra el banco). Nunca puede exceder el total.
    if (dto.propina != null && Number(dto.propina) > Number(dto.monto)) {
      throw new BadRequestException(
        'La propina no puede ser mayor que el monto total pagado.',
      );
    }
    // «Pago de AFAC» (16-oct-2026, invariante 90): oficina, solo Permiso,
    // detrás de la sonda; ANTES de tocar la BD.
    await this.validarPagoAfacAlta(dto, rol);
    // «Es el pago al operador externo» (27-oct-2026, invariante 110):
    // oficina, vuelo cubierto por externo y categoría de columnas del vuelo.
    await this.validarPagoOperadorAlta(dto, rol);
    // «TUA incluida en este gasto» (13-oct-2026, invariante 66; solo llega
    // de la oficina): sin la migración un NÚMERO es 409 (jamás un guardado
    // que se pierde) y un null se omite; con ella, solo en facturas de
    // aeropuerto y ≤ monto − propina.
    if (dto.tua_incluida !== undefined) {
      if (!(await tuaIncluidaDisponible(this.supabase.service))) {
        if (dto.tua_incluida !== null) {
          throw new ConflictException({
            message: MENSAJE_TUA_INCLUIDA_NO_DISPONIBLE,
            error: CODIGO_TUA_INCLUIDA.NO_DISPONIBLE,
            details: { migracion: MIGRACION_TUA_INCLUIDA },
          });
        }
        delete dto.tua_incluida;
      } else {
        const e = errorTuaIncluidaAlta({
          tua: dto.tua_incluida,
          monto: Number(dto.monto),
          propina: Number(dto.propina ?? 0),
          categoria: dto.categoria,
          moneda: dto.moneda,
        });
        if (e) throw new BadRequestException(e);
      }
    }
    const payload: Record<string, unknown> = {
      usuario_captura_id: capturaId,
      origen,
      // Prellenado con IA desde la app (flujo admin): pendiente del visto
      // bueno de administración en el panel. No bloquea nada. Una matrícula
      // que no coincide con el avión asignado también exige visto bueno.
      // Un combustible corregido al del avión (invariante 43) también.
      requiere_visto_bueno:
        dto.requiere_visto_bueno === true ||
        discrepanciaMatricula != null ||
        combustibleCorregido != null,
      categoria: dto.categoria,
      monto: dto.monto,
      propina: dto.propina ?? 0,
      // TUA de oficina (13-oct-2026): la llave SOLO viaja si llegó (el alta
      // de campo y la de siempre jamás la nombran).
      ...(dto.tua_incluida !== undefined
        ? { tua_incluida: dto.tua_incluida }
        : {}),
      // Pago de AFAC (invariante 90): la llave SOLO viaja si quedó tras la
      // validación (true de oficina en un Permiso, con la migración).
      ...(dto.es_pago_afac === true ? { es_pago_afac: true } : {}),
      // Pago al operador externo (invariante 110): la llave SOLO viaja si
      // quedó tras la validación (true de oficina en un vuelo externo).
      ...(dto.es_pago_operador_externo === true
        ? { es_pago_operador_externo: true }
        : {}),
      // Por pagar (invariante 93): la llave SOLO viaja en `true` (con la
      // migración); un gasto pagado deja el default de la columna (false).
      ...(porPagarAlta ? { por_pagar: true } : {}),
      moneda: dto.moneda,
      // TC del gasto a 6 decimales (fuente única tc.util, 17-sep-2026): lo
      // que se guarda es lo que convierte. 0/negativo ⇒ null (el CHECK de la
      // BD ya solo admite null o > 0).
      tc_gasto: normalizarTc(dto.tc_gasto),
      fecha_gasto: dto.fecha_gasto,
      medio_pago: dto.medio_pago,
      tarjeta_terminacion: tarjetaTerminacion,
      // La llave SOLO viaja con cuenta (invariante 98).
      ...(cuentaBancariaId ? { cuenta_bancaria_id: cuentaBancariaId } : {}),
      // «Registrar gasto» de una compra (invariante 101): ligado desde que
      // nace (el CHECK `gasto_compra_rol_chk` exige las dos llaves juntas).
      ...(opts.compra
        ? { compra_id: opts.compra.id, compra_rol: opts.compra.rol }
        : {}),
      // Gasto PROPIO de la tienda (invariante 153): la llave SOLO viaja en
      // TIENDA (ya validado arriba); el resto deja el default de la columna
      // y un pago de compra lo marca el trigger de la BD.
      ...(esAltaDeTienda ? { unidad_negocio: UNIDAD_TIENDA } : {}),
      vuelo_id: dto.vuelo_id,
      escala_id: dto.escala_id,
      aeronave_id: aeronaveId,
      proveedor_id: dto.proveedor_id,
      litros: dto.litros,
      tipo_combustible: tipoCombustible,
      lugar: dto.lugar,
      fecha_hora_carga: dto.fecha_hora_carga,
      estatus_comprobante: dto.estatus_comprobante ?? 'SIN_COMPROBANTE',
      // Sin valor explícito se omite la llave: manda el default de la BD
      // (PENDIENTE) y el trigger del amarre de factura recibida.
      estatus_facturacion: dto.estatus_facturacion,
      foto_url: dto.foto_url,
      valor_ia_extraido: dto.valor_ia_extraido,
      duplicado_sospechado: await this.looksLikeDuplicate(dto),
      folio_ticket: dto.folio_ticket?.trim() || null,
      // Idempotencia (29-ago): un reintento con la misma llave colisiona en
      // uq_gasto_client_request y devuelve la fila EXISTENTE (abajo).
      client_request_id: dto.client_request_id ?? null,
      // Auditoría (7-sep): cuándo se capturó de verdad; created_at = llegada.
      capturado_en: capturadoEn,
      notas,
      created_by: userId,
      updated_by: userId,
    };

    // CIERRE DE MES (16-oct-2026, invariante 89): 409 MES_CERRADO si el gasto
    // CUENTA en un mes cerrado — eje vuelo ⇒ mes CONTABLE del vuelo (un
    // gasto de un vuelo diferido a un mes abierto pasa aunque su fecha sea
    // del mes cerrado); eje gasto ⇒ `fecha_gasto`. Un REPLAY (la misma
    // llave ya creó el gasto) nunca rebota: devuelve el existente abajo.
    await assertGastoEnMesAbierto(
      this.supabase.service,
      [
        {
          categoria: (payload.categoria as string | null) ?? null,
          fecha_gasto: (payload.fecha_gasto as string | null) ?? null,
          monto: (payload.monto as number | string | null) ?? null,
          vuelo_id: (payload.vuelo_id as string | null) ?? null,
          aeronave_id: (payload.aeronave_id as string | null) ?? null,
          escala_id: (payload.escala_id as string | null) ?? null,
        },
      ],
      dto.client_request_id
        ? () => this.gastoConLlaveExiste(dto.client_request_id as string)
        : undefined,
    );

    // CANDADO por folio/remisión: el mismo ticket capturado dos veces trae
    // el mismo folio, sin importar quién ni cuántos días después. El pre-check
    // da el mensaje con detalle; el índice único de la BD cubre la carrera.
    await this.assertFolioTicketLibre(dto.folio_ticket);

    // CANDADO DE VENTANA (29-ago, mientras vivan APKs sin llave de
    // idempotencia): un payload SIN client_request_id NI folio_ticket que es
    // IDÉNTICO a un gasto del mismo capturista creado hace < 90 s es casi
    // seguro el reintento del outbox/doble tap (pares reales en prod con
    // 3-5 s de diferencia). Con notas distintas o con llave/folio JAMÁS
    // bloquea.
    if (!dto.client_request_id && !dto.folio_ticket?.trim()) {
      await this.assertNoCapturaRepetida(
        dto,
        capturaId,
        notas ?? null,
        aeronaveId ?? null,
      );
    }

    // «No obtenida» con motivo (invariante 115): valida y escribe la nota
    // SOLO con la migración; sin estatus ni nota no toca el payload.
    await this.prepararNotaFacturacion(dto, payload, null, null);
    const { data, error } = await this.supabase.service
      .from('gasto')
      .insert(payload)
      .select(await this.cols())
      .maybeSingle();
    if (error) {
      if (error.code === '23503')
        throw new BadRequestException(
          `Referenced entity not found: ${error.message}`,
        );
      // NO_FACTURABLE / NO_OBTENIDA contra una base SIN su migración: el
      // CHECK viejo lo rechaza. 400 que dice qué hacer, no un 409 genérico.
      const sinMigracion = mensajeEstatusSinMigracion(
        error,
        dto.estatus_facturacion,
      );
      if (sinMigracion) throw new BadRequestException(sinMigracion);
      this.lanzarErrorComisionVendedor(error, dto.categoria);
      // CHECK de BD (medio↔tarjeta, propina, monto): 409 legible, nunca 500
      // (un 500 dispara el reintento del outbox de la app y se repetiría).
      if (error.code === '23514')
        throw new ConflictException(mensajeCheckGasto(error));
      if (error.code === '23505') {
        // Colisión de la LLAVE DE IDEMPOTENCIA: el gasto YA se creó en un
        // intento anterior (timeout tras commit / doble flush del outbox).
        // Se devuelve la fila existente con el mismo shape que un alta
        // normal: el reintento se vuelve inocuo.
        if (
          dto.client_request_id &&
          error.message.includes('uq_gasto_client_request')
        ) {
          const { data: existente, error: exErr } = await this.supabase.service
            .from('gasto')
            .select(await this.cols())
            .eq('client_request_id', dto.client_request_id)
            .maybeSingle();
          if (!exErr && existente) {
            this.logger.log(
              `Gasto idempotente: reintento con client_request_id ${dto.client_request_id} → se devuelve el gasto existente ${existente.id as string} (sin duplicar).`,
            );
            return {
              data: conEstadoPago(existente, hoyAlta),
              despues: [] as Array<() => void>,
              replay: true,
            };
          }
        }
        throw new ConflictException(
          `Ya existe un gasto con el folio/remisión "${dto.folio_ticket}": es el mismo pago capturado dos veces. Si de verdad es otro ticket, corrige el folio.`,
        );
      }
      throw new Error(error.message);
    }

    // Lo que el alta hace DESPUÉS del insert, en su orden de siempre (ver
    // `crearGastoInterno`): se ARMA aquí y lo corre quien llama.
    const despues: Array<() => void> = [];
    // Aviso inmediato a oficina del cruce de matrícula (no solo en notas):
    // mismo canal que las discrepancias del enriquecimiento IA.
    if (discrepanciaMatricula && data && opts?.notificar !== false) {
      const avisoMat = {
        tipo: 'alerta_sistema',
        titulo: 'Matrícula del comprobante no coincide',
        cuerpo: `${etiquetaCategoriaGasto(dto.categoria)} · $${Number(dto.monto).toFixed(2)} ${dto.moneda}: ${discrepanciaMatricula}. Corrige el avión del gasto si aplica.`,
        data: { gasto_id: data.id as string },
        link: '/admin/expenses',
      };
      despues.push(() => {
        void this.notifications.notifyRole(Rol.ADMIN, avisoMat);
        void this.notifications.notifyRole(Rol.ANALISTA, avisoMat);
      });
    }
    // Mismo canal para el combustible corregido al del avión (invariante 43):
    // texto propio de `avisoCombustibleCorregido`.
    if (combustibleCorregido && data && opts?.notificar !== false) {
      const texto = avisoCombustibleCorregido({
        resultado: combustibleCorregido.resultado,
        matricula: combustibleCorregido.matricula,
        litros: dto.litros ?? null,
        monto: Number(dto.monto),
        moneda: dto.moneda,
      });
      const avisoComb = {
        tipo: 'alerta_sistema',
        titulo: texto.titulo,
        cuerpo: texto.cuerpo,
        data: {
          gasto_id: data.id as string,
          motivo: 'combustible_corregido',
        },
        link: '/admin/expenses',
      };
      // Sin el actor (como «gasto_registrado»): la oficina que captura en el
      // panel ya vio el aviso ámbar y la respuesta; no se avisa a sí misma.
      despues.push(() => {
        void this.notifications.notifyRole(Rol.ADMIN, avisoComb, userId);
        void this.notifications.notifyRole(Rol.ANALISTA, avisoComb, userId);
      });
    }

    // Captura OFFLINE con foto: el piloto no tuvo IA en campo — el servidor
    // lee el comprobante ahora y completa lo que falte (como el tacómetro:
    // la operación no se detiene y el dato llega completo igual).
    if (dto.leer_con_ia === true && dto.foto_url) {
      const fotoUrl = dto.foto_url;
      despues.push(() => {
        void this.enriquecerGastoConIA(
          (data as { id: string }).id,
          fotoUrl,
          userId,
        ).catch((err) =>
          this.logger.warn(
            `Enriquecimiento IA del gasto falló: ${err instanceof Error ? err.message : String(err)}`,
          ),
        );
      });
    }

    // AUTO-CRUCE con el banco (15-sep-2026): si el estado de cuenta ya se
    // importó, este gasto se concilia solo en cuanto se captura. El alta por
    // la suma (invariante 76) lo apaga: la liga la eligió la persona.
    if (opts?.autoCruce !== false) {
      despues.push(() => this.cruzarConBancoBestEffort(data, userId));
    }

    // Aviso a admin: el piloto subió un gasto desde campo.
    if (opts?.notificar !== false) {
      const avisoAlta = {
        tipo: 'gasto_registrado',
        titulo: 'Gasto registrado',
        cuerpo: `${etiquetaCategoriaGasto(dto.categoria)} · ${dto.moneda} ${Number(dto.monto).toLocaleString('en-US')}`,
        data: {
          gasto_id: (data as { id: string }).id,
          vuelo_id: dto.vuelo_id ?? null,
        },
        link: dto.vuelo_id
          ? `/admin/flights/${dto.vuelo_id}`
          : '/admin/expenses',
      };
      despues.push(() => {
        void this.notifications.notifyRole(Rol.ADMIN, avisoAlta, userId);
      });
    }

    // Invariante 93: la fila con `por_pagar` + `estado_pago` (con la migración).
    return { data: conEstadoPago(data!, hoyAlta), despues, replay: false };
  }

  // =====================================================================
  // VARIOS CARGOS → UN GASTO, «Créalo por la suma» (14-oct-2026, API 0.0.77,
  // invariante 76): `POST /v1/expenses` con `conciliar_con_movimientos`.
  // =====================================================================

  /**
   * El gasto nace y queda ligado a sus 2..50 cargos en la MISMA petición, o
   * no queda nada:
   *  (1) refacción a Inventario/Tienda ⇒ 400 INVENTARIO_NO_DESDE_CARGOS;
   *  (2) sin `client_request_id` ⇒ 400 CLIENT_REQUEST_ID_REQUERIDO;
   *  (3) sin la migración 20261014000002 (o sin el módulo) ⇒ 503 sin crear;
   *  (4) REPLAY por la llave: mismos monto/moneda/medio ⇒ la RPC
   *      (idempotente) y `idempotente: true`; otros datos ⇒ 409
   *      CLIENT_REQUEST_ID_EN_USO;
   *  (5) prevalidación PURA de los cargos ⇒ 4xx «No se registró el gasto:
   *      …» SIN crear;
   *  (6) alta SIN auto-cruce y con lo de después DIFERIDO;
   *  (7) la RPC atómica; bien ⇒ avisos y relectura;
   *  (8) mal ⇒ se RETIRA el gasto (`remove`) y se relanza el error con el
   *      prefijo y `details.compensado: true`;
   *  (9) si el retiro también falla ⇒ 500 GASTO_SIN_VINCULAR {gasto_id}.
   */
  private async crearConCargos(
    dto: CreateGastoDto,
    idsRaw: string[],
    userId: string,
    rol?: Rol,
  ) {
    if (dto.inventario != null) {
      throw new BadRequestException({
        message: MENSAJE_INVENTARIO_NO_DESDE_CARGOS,
        error: 'INVENTARIO_NO_DESDE_CARGOS',
      });
    }
    const llave = dto.client_request_id;
    if (!llave) {
      throw new BadRequestException({
        message: MENSAJE_CLIENT_REQUEST_ID_REQUERIDO,
        error: 'CLIENT_REQUEST_ID_REQUERIDO',
      });
    }
    const conciliacion = this.conciliacion;
    if (!conciliacion || !(await conciliacion.cargosAGastoDisponible())) {
      throw errorCargosAGastoNoDisponible();
    }
    const ids = [...new Set(idsRaw.map((x) => String(x).trim().toLowerCase()))];
    // (4) REPLAY: la llave ya creó un gasto (respuesta perdida, doble clic,
    // o «vuelve a pulsar Guardar» tras un GASTO_SIN_VINCULAR).
    const previo = await this.gastoPorLlave(llave);
    if (previo) return this.replayAltaConCargos(previo, dto, ids, userId);
    // GASTOS POR PAGAR (invariante 93): un cargo del banco YA es el pago:
    // con la migración, una fecha futura ⇒ 400 POR_PAGAR_FECHA_FUTURA sin
    // crear nada, y el alta nunca nace «por pagar» (`sinPorPagar`).
    const fechaCargos = String(dto.fecha_gasto ?? '').slice(0, 10);
    if (
      fechaCargos > hoyCancun() &&
      (await porPagarDisponible(this.supabase.service))
    ) {
      throw new BadRequestException({
        message: MENSAJE_POR_PAGAR_FECHA_FUTURA,
        error: CODIGO_POR_PAGAR_FECHA_FUTURA,
        details: { fecha_gasto: fechaCargos, hoy: hoyCancun() },
      });
    }
    // (5) Prevalidación SIN crear (la RPC lo vuelve a validar todo).
    await conciliacion.prevalidarCargosParaGastoNuevo(ids, {
      moneda: String(dto.moneda ?? ''),
      monto: Number(dto.monto),
      medio_pago: String(dto.medio_pago ?? ''),
      fecha_gasto: dto.fecha_gasto ?? null,
    });
    // (6) Alta sin auto-cruce; avisos, lectura IA y demás DIFERIDOS.
    const creado = await this.crearGastoInterno(dto, userId, rol, {
      autoCruce: false,
      sinPorPagar: true,
    });
    const gasto = creado.data as Record<string, unknown>;
    // Carrera de la llave (23505): otro intento ya lo había creado.
    if (creado.replay) {
      return this.replayAltaConCargos(gasto, dto, ids, userId);
    }
    const gastoId = String(gasto.id);
    // (7) La liga atómica.
    let liga: LigaCargosAGasto;
    try {
      liga = await conciliacion.ligarCargosAGasto(gastoId, ids, userId, {
        accion: 'crear',
      });
    } catch (err) {
      // (8) Compensación: el gasto se retira (jamás un gasto a medias).
      try {
        await this.remove(gastoId, userId, rol);
      } catch (errRetiro) {
        this.logger.error(
          `Alta por la suma: la liga del gasto ${gastoId} con ${ids.length} cargo(s) falló (${err instanceof Error ? err.message : String(err)}) y su retiro TAMBIÉN (${errRetiro instanceof Error ? errRetiro.message : String(errRetiro)}): queda registrado sin vincular.`,
        );
        throw new InternalServerErrorException({
          message: MENSAJE_GASTO_SIN_VINCULAR,
          error: 'GASTO_SIN_VINCULAR',
          details: { gasto_id: gastoId },
        });
      }
      this.logger.warn(
        `Alta por la suma: la liga del gasto ${gastoId} con ${ids.length} cargo(s) falló (${err instanceof Error ? err.message : String(err)}); el gasto se retiró.`,
      );
      throw errorAltaConCargosCompensada(err);
    }
    for (const f of creado.despues) f();
    const fresco = (await this.releerGasto(gastoId)) ?? gasto;
    this.logger.log(
      `Alta por la suma: gasto ${gastoId} creado y vinculado a ${ids.length} cargo(s) (usuario ${userId}); cubierto=${liga.gasto_estado.cubierto}`,
    );
    return {
      ...fresco,
      conciliacion: {
        movimiento_ids: ids,
        idempotente: liga.idempotente,
        partes: liga.partes,
        gasto_estado: liga.gasto_estado,
      },
    };
  }

  /** El gasto que ya creó esta llave de captura (o null). Un error se LANZA. */
  private async gastoPorLlave(
    llave: string,
  ): Promise<Record<string, unknown> | null> {
    const { data, error } = await this.supabase.service
      .from('gasto')
      .select(await this.cols())
      .eq('client_request_id', llave)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data ?? null;
  }

  /**
   * REPLAY del alta por la suma: la llave ya creó un gasto. Con los MISMOS
   * monto, moneda y medio se reintenta la liga (la RPC es idempotente: lo
   * ya ligado no se repite) y la respuesta dice `idempotente: true`; con
   * otros datos ⇒ 409 CLIENT_REQUEST_ID_EN_USO. Si la RPC falla aquí NO se
   * retira nada (el gasto es de un intento anterior): el error sale con
   * `details.gasto_id`.
   */
  private async replayAltaConCargos(
    previo: Record<string, unknown>,
    dto: CreateGastoDto,
    ids: string[],
    userId: string,
  ) {
    const gastoId = String(previo.id);
    const texto = (v: unknown) => (typeof v === 'string' ? v : '');
    const mismo =
      Math.abs(Number(previo.monto) - Number(dto.monto)) < 0.005 &&
      texto(previo.moneda) === texto(dto.moneda) &&
      texto(previo.medio_pago) === texto(dto.medio_pago);
    if (!mismo) {
      throw new ConflictException({
        message: MENSAJE_CLIENT_REQUEST_ID_EN_USO,
        error: 'CLIENT_REQUEST_ID_EN_USO',
        details: { gasto_id: gastoId },
      });
    }
    let liga: LigaCargosAGasto;
    try {
      liga = await this.conciliacion!.ligarCargosAGasto(gastoId, ids, userId);
    } catch (err) {
      throw errorConGastoId(err, gastoId);
    }
    const fresco = (await this.releerGasto(gastoId)) ?? previo;
    this.logger.log(
      `Alta por la suma (replay de la llave): gasto ${gastoId} con ${ids.length} cargo(s) (usuario ${userId}); cubierto=${liga.gasto_estado.cubierto}`,
    );
    return {
      ...fresco,
      conciliacion: {
        movimiento_ids: ids,
        idempotente: true,
        partes: liga.partes,
        gasto_estado: liga.gasto_estado,
      },
    };
  }

  /**
   * Lee el comprobante de un gasto capturado OFFLINE y completa los campos
   * que el piloto no pudo llenar. REGLAS: lo manual NUNCA se pisa (el monto
   * jamás se toca; si la IA lee otro total, se anota para revisión). Se
   * completa: desglose→notas, fecha del ticket, categoría (solo si quedó
   * OTRO), tarjeta (solo con medio TARJETA_CORP; el medio jamás se pisa),
   * litros/lugar en GAS, matrícula→aeronave si estaba vacía.
   */
  /**
   * Reanaliza el comprobante YA GUARDADO de un gasto con la IA de visión
   * (botón del panel, 24-ago-2026): gastos capturados antes de una mejora
   * del prompt (p. ej. la separación Operación/TUA/FBO) se quedaban con la
   * lectura vieja pegada. SOLO-LECTURA a propósito: no persiste nada — la
   * lectura vuelve al panel para prellenar el formulario y `valor_ia_extraido`
   * se guarda JUNTO con el PATCH cuando el humano confirma (misma
   * transacción que las notas: sin divergencia notas↔jsonb, y Cancelar
   * de verdad descarta; ronda adversarial 24-ago).
   *
   * Multi-hoja: el alta admin de la app guarda las hojas 2..N en
   * `valor_ia_extraido.fotos_adicionales` — se mandan TODAS a la IA (leer
   * solo la hoja 1 daría un total parcial que parece bueno).
   */
  async reanalizarConIA(gastoId: string, userId?: string) {
    // Misma ruta /vision/gasto que la captura, pero categoría propia en el
    // registro de consumo: la decide el call site, nunca pyservices.
    const reg = {
      categoria: 'REANALISIS',
      usuarioId: userId ?? null,
      contexto: { gasto_id: gastoId },
    };
    const gasto = (await this.findById(gastoId)) as {
      foto_url?: string | null;
      valor_ia_extraido?: { fotos_adicionales?: unknown } | null;
    };
    const path = gasto.foto_url ?? null;
    if (!path) {
      throw new BadRequestException(
        'El gasto no tiene comprobante que analizar',
      );
    }
    const fotosAdicionales = Array.isArray(
      gasto.valor_ia_extraido?.fotos_adicionales,
    )
      ? (gasto.valor_ia_extraido.fotos_adicionales as unknown[]).filter(
          (f): f is string => typeof f === 'string' && f.length > 0,
        )
      : [];
    const paths = [path, ...fotosAdicionales];
    const urls = await this.signPhotos(paths, SEGUNDOS_URL_PUNTUAL);
    if (!urls[path]) {
      throw new BadRequestException('No se pudo firmar el comprobante');
    }
    const lower = path.toLowerCase();
    let lectura: Awaited<ReturnType<VisionService['readGastoTicket']>>;
    if (lower.endsWith('.pdf')) {
      const b64 = await this.descargarBase64(urls[path]);
      lectura = b64
        ? await this.vision.readGastoTicket({ pdfBase64: b64 }, reg)
        : null;
    } else if (/\.(xlsx|xls|csv)$/.test(lower)) {
      const b64 = await this.descargarBase64(urls[path]);
      lectura = b64
        ? await this.vision.readGastoTicket(
            {
              excelBase64: b64,
              excelFilename: path.split('/').pop() ?? 'comprobante.xlsx',
            },
            reg,
          )
        : null;
    } else if (fotosAdicionales.length > 0) {
      // Factura multi-hoja: todas las páginas juntas (Claude las descarga).
      lectura = await this.vision.readGastoTicket(
        {
          images: paths
            .filter((pp) => urls[pp])
            .map((pp) => ({ imageUrl: urls[pp] })),
        },
        reg,
      );
    } else {
      // Imagen: Claude descarga la URL firmada — sin re-subir bytes.
      lectura = await this.vision.readGastoTicket(
        { imageUrl: urls[path] },
        reg,
      );
    }
    if (!lectura) return { disponible: false as const };
    if (lectura.motivo && lectura.monto === undefined) {
      return { disponible: false as const, motivo: lectura.motivo };
    }
    // Las hojas adicionales viven SOLO en este jsonb: la llave se conserva
    // en la lectura que el panel guardará (perderla dejaría fotos huérfanas).
    return {
      disponible: true as const,
      ...lectura,
      ...(fotosAdicionales.length > 0
        ? { fotos_adicionales: fotosAdicionales }
        : {}),
    };
  }

  /** Bytes de una URL firmada del bucket, en base64 (PDF/Excel a la IA). */
  private async descargarBase64(url: string): Promise<string | null> {
    try {
      const res = await fetch(url);
      if (!res.ok) return null;
      return Buffer.from(await res.arrayBuffer()).toString('base64');
    } catch {
      return null;
    }
  }

  private async enriquecerGastoConIA(
    gastoId: string,
    fotoPath: string,
    userId: string,
  ): Promise<void> {
    const urls = await this.signPhotos([fotoPath], SEGUNDOS_URL_PUNTUAL);
    const imageUrl = urls[fotoPath];
    if (!imageUrl) return;
    const ai = await this.vision.readGastoTicket(
      { imageUrl },
      {
        usuarioId: userId,
        contexto: { gasto_id: gastoId, origen: 'offline_enriquecimiento' },
      },
    );
    if (!ai || ai.monto === undefined || !ai.legible) return;

    const gasto = await this.findById(gastoId);
    const patch: Record<string, unknown> = {
      valor_ia_extraido: ai,
      updated_by: userId,
    };

    // REGLA: lo que el piloto CAPTURÓ nunca se sobreescribe. Solo se llenan
    // huecos; toda diferencia IA-vs-captura se anota con ⚠ y se avisa a
    // oficina — los pilotos también se equivocan y debe quedar visible.
    const discrepancias: string[] = [];

    // Categoría: la app ya NO preselecciona OTRO (24-ago) — un OTRO que
    // llega es elección deliberada (desde el 13-oct-2026 el comisariato de
    // pasajeros tiene categoría propia, COMISARIATO, invariante 63; un OTRO
    // con vuelo ya solo es gasto de empresa). La IA nunca pisa la
    // categoría: toda diferencia queda como discrepancia visible para que
    // oficina decida en Verificar.
    if (ai.categoria_sugerida && ai.categoria_sugerida !== gasto.categoria) {
      discrepancias.push(
        `categoría capturada ${etiquetaCategoriaGasto(gasto.categoria as string)}, la IA sugiere ${etiquetaCategoriaGasto(ai.categoria_sugerida)}`,
      );
    }
    // Fecha: NO se pisa; si el ticket trae otra, discrepancia.
    if (
      ai.fecha &&
      /^\d{4}-\d{2}-\d{2}$/.test(ai.fecha) &&
      ai.fecha !== (gasto.fecha_gasto as string | null)
    ) {
      discrepancias.push(
        `fecha capturada ${gasto.fecha_gasto as string}, el ticket dice ${ai.fecha}`,
      );
    }
    // Moneda distinta = monto probablemente en la divisa equivocada.
    if (ai.moneda && ai.moneda !== gasto.moneda) {
      discrepancias.push(
        `moneda capturada ${gasto.moneda as string}, el ticket está en ${ai.moneda}`,
      );
    }
    // Total: nunca se toca; diferencia → discrepancia. El ticket puede NO
    // traer la propina impresa (se agrega en la terminal): la lectura IA es
    // consistente si coincide con el total pagado O con el ticket (monto −
    // propina) — si no se acepta esa segunda forma, el flujo feliz de
    // propina dispararía una alerta falsa en cada sync.
    const montoTicket = Number(gasto.monto) - Number(gasto.propina ?? 0);
    if (
      ai.monto != null &&
      Math.abs(Number(gasto.monto) - ai.monto) > 0.01 &&
      Math.abs(montoTicket - ai.monto) > 0.01
    ) {
      discrepancias.push(
        `total capturado $${Number(gasto.monto).toFixed(2)} ${gasto.moneda}, la IA leyó $${ai.monto.toFixed(2)} ${ai.moneda ?? ''}`,
      );
    }
    // Medio y tarjeta (3-sep): el medio_pago JAMÁS se reescribe desde la IA
    // (lo eligió el piloto; la app ya no lo preselecciona). La terminación
    // solo se sella con TARJETA_CORP — con otro medio el CHECK gasto_check
    // (23514) tiraba TODO el enriquecimiento (desglose, folio, litros) con
    // un simple warn. Medio de bolsillo con voucher bancario → ⚠.
    const cruce = cruzarMedioConIa(
      {
        medio_pago: gasto.medio_pago as string | null,
        tarjeta_terminacion: gasto.tarjeta_terminacion as string | null,
      },
      ai,
    );
    if (cruce.sellarTerminacion) {
      patch.tarjeta_terminacion = cruce.sellarTerminacion;
    }
    if (cruce.discrepancia) discrepancias.push(cruce.discrepancia);
    if (gasto.categoria === 'GAS' || ai.categoria_sugerida === 'GAS') {
      if (gasto.litros == null && (ai as { litros?: number }).litros != null) {
        patch.litros = (ai as { litros?: number }).litros;
      }
    }
    // Folio/remisión del ticket: llenar si falta. Si el folio leído YA existe
    // en otro gasto, NO se escribe (el índice único reventaría el patch):
    // se marca posible duplicado y queda la nota — es justo el caso "dos
    // personas capturaron el mismo ticket" detectado por la foto.
    // `folioTicketDeLectura` (6-oct-2026): la MISMA regla que el cron
    // `gastos-releer-folio` (recorte, 60 caracteres, sin «S/N»).
    const folioLeido = gasto.folio_ticket
      ? null
      : folioTicketDeLectura(ai.folio);
    if (folioLeido) {
      const norm = normalizarFolio(folioLeido);
      if (norm && norm.length >= FOLIO_CANDADO_MIN) {
        const { data: repetido } = await this.supabase.service
          .from('gasto')
          .select('id')
          .eq('folio_ticket_norm', norm)
          .neq('id', gastoId)
          .limit(1);
        if ((repetido ?? []).length > 0) {
          patch.duplicado_sospechado = true;
          discrepancias.push(
            `el folio ${folioLeido} del ticket YA está capturado en otro gasto — posible pago duplicado`,
          );
        } else {
          patch.folio_ticket = folioLeido;
        }
      } else if (norm) {
        patch.folio_ticket = folioLeido;
      }
    }
    // Matrícula del documento → avión (saca el gasto de la bandeja solo).
    if (ai.matricula) {
      const { data: aviones } = await this.supabase.service
        .from('aeronave')
        .select('id, matricula')
        .eq('activa', true);
      const norm = (m: string) => m.toUpperCase().replace(/[^A-Z0-9]/g, '');
      const match = (aviones ?? []).find(
        (a) => norm(a.matricula as string) === norm(ai.matricula!),
      );
      if (
        match &&
        !gasto.aeronave_id &&
        // Un gasto PERSONAL del dueño, GASOLINA (vehículos) o VISITA JAMÁS
        // recibe avión — ni siquiera si el comprobante trae una matrícula:
        // este update va directo a la tabla y brincaría el candado de
        // update().
        gasto.categoria !== 'PERSONAL_DUENO' &&
        gasto.categoria !== 'GASOLINA' &&
        gasto.categoria !== 'VISITA'
      ) {
        patch.aeronave_id = match.id;
      } else if (match && gasto.aeronave_id && match.id !== gasto.aeronave_id) {
        discrepancias.push(
          `el documento trae la matrícula ${match.matricula as string} pero el gasto está asignado a otro avión`,
        );
      }
    }

    // Notas: bloque IA (desglose con la regla FBO+IVA + proveedor +
    // matrícula), añadido DESPUÉS de lo que el piloto escribió, y las ⚠
    // discrepancias.
    // El desglose cuadra contra el TICKET (monto − propina): la propina de
    // terminal no aparece en los renglones impresos.
    const lineas: string[] = desgloseGastoLineas(
      (ai.conceptos ?? []).filter(
        (c) => c.concepto && Number.isFinite(c.monto),
      ),
      montoTicket,
      (ai.moneda ?? gasto.moneda) as string,
      // TUA leída APARTE por la IA (13-oct-2026): solo con tabla que cuadra.
      { tuaMonto: tuaMontoDeIa(ai) },
    );
    const extras = [ai.matricula, ai.proveedor, ai.concepto]
      .filter((v): v is string => !!v && v.trim().length > 0)
      .join(' · ');
    if (extras) lineas.push(extras);
    for (const d of discrepancias) lineas.push(`⚠ ${d} — revisar`);
    if (lineas.length > 0) {
      const bloque = `[IA al sincronizar]\n${lineas.join('\n')}`;
      patch.notas = gasto.notas ? `${gasto.notas}\n\n${bloque}` : bloque;
    }

    const { error } = await this.supabase.service
      .from('gasto')
      .update(patch)
      .eq('id', gastoId);
    if (error) throw new Error(error.message);

    // Con discrepancias, oficina se entera de inmediato (no solo en notas).
    if (discrepancias.length > 0) {
      const aviso = {
        tipo: 'alerta_sistema',
        titulo: 'Gasto con discrepancias IA vs captura',
        cuerpo: `${etiquetaCategoriaGasto(gasto.categoria as string)} · $${Number(gasto.monto).toFixed(2)} ${gasto.moneda as string}: ${discrepancias[0]}${discrepancias.length > 1 ? ` (+${discrepancias.length - 1} más)` : ''}`,
        data: { gasto_id: gastoId },
        link: '/admin/expenses',
      };
      void this.notifications.notifyRole(Rol.ADMIN, aviso);
      void this.notifications.notifyRole(Rol.ANALISTA, aviso);
    }
    this.logger.log(
      `Gasto ${gastoId} enriquecido con IA al sincronizar (${discrepancias.length} discrepancias)`,
    );
  }

  /**
   * Posible duplicado (doble captura). Dos reglas, deterministas — más fiable
   * que IA para esto:
   * - CON proveedor: mismo proveedor + monto + moneda, fecha ±DUP_DAYS
   *   (regla del diseño funcional).
   * - SIN proveedor (capturas del piloto/mecánico desde la app): misma
   *   categoría + monto + moneda, fecha ±DUP_DAYS_SIN_PROVEEDOR — ventana más
   *   corta para no marcar falsos positivos (dos taxis iguales en días
   *   distintos).
   * El flag NUNCA bloquea: la app avisa al capturista y el admin lo lista.
   * El candado DURO es aparte y por folio (assertFolioTicketLibre).
   */
  /**
   * CANDADO DURO anti-duplicados por folio/remisión: si otro gasto ya tiene
   * el MISMO folio normalizado (4+ alfanuméricos), 409 con un mensaje que
   * identifica al gasto existente. Usa la columna generada folio_ticket_norm
   * (misma regla que el índice único, que cubre la carrera). Los folios
   * cortos no bloquean: demasiado genéricos — solo llevan el flag blando.
   */
  /**
   * Resuelve el tramo (escala) al que se enlaza un gasto: vuelo dueño y avión
   * CON HERENCIA (`escala.aeronave_id ?? vuelo.aeronave_id`, regla de todo
   * el sistema). Es la misma resolución que `avionDelGasto` aplica al LEER
   * (balance por avión, reparto, Libro Dinero): sellar aquí lo mismo evita
   * que la lista/filtros del panel (aeronave_id crudo) digan otro avión.
   */
  private async resolverTramoGasto(escalaId: string): Promise<TramoGastoRef> {
    const { data, error } = await this.supabase.service
      .from('escala')
      .select(
        'id, vuelo_id, orden, origen_iata, destino_iata, aeronave_id, aeronave:aeronave!aeronave_id(matricula), vuelo:vuelo!vuelo_id(aeronave_id, aeronave:aeronave!aeronave_id(matricula))',
      )
      .eq('id', escalaId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) {
      throw new BadRequestException(
        'La escala (tramo) seleccionada no existe.',
      );
    }
    const propia = data.aeronave as unknown as { matricula: string } | null;
    const vuelo = data.vuelo as unknown as {
      aeronave_id: string | null;
      aeronave: { matricula: string } | null;
    } | null;
    const aeronaveId =
      (data.aeronave_id as string | null) ?? vuelo?.aeronave_id ?? null;
    return {
      escala_id: data.id as string,
      vuelo_id: data.vuelo_id as string,
      aeronave_id: aeronaveId,
      matricula: data.aeronave_id
        ? (propia?.matricula ?? null)
        : (vuelo?.aeronave?.matricula ?? null),
      tramo: `${data.origen_iata as string}→${data.destino_iata as string}`,
    };
  }

  /**
   * Aviso ⚠ para notas cuando el usuario manda un avión EXPLÍCITO distinto
   * al que voló el tramo del gasto. No bloquea (puede ser deliberado), pero
   * deja claro que balance/reparto cuentan el gasto al avión del TRAMO
   * (`avionDelGasto`). Null si no hay tramo, no hay avión explícito o
   * coinciden.
   */
  /**
   * Terminación que se SELLA en `tarjeta_terminacion` — fuente única de
   * create y update (3-sep-2026). "TARJETA CORP por detrás" (26-ago): el
   * usuario solo elige "Tarjeta corporativa" y la terminación se resuelve
   * en este orden: (1) valor explícito del cliente (oficina / APK viejo con
   * selector), (2) la que la IA leyó en el VOUCHER (máxima fidelidad: es la
   * tarjeta que de verdad pagó), (3) la tarjeta ASIGNADA al capturador en
   * el catálogo (vínculo de Tarjetas corp.; con varias, la más reciente).
   * Así el tablero "por tarjeta" queda completo sin confundir a nadie; si
   * el voucher contradice lo sellado, `cruzarMedioConIa` lo grita. Con
   * cualquier otro medio devuelve null: el CHECK `gasto_check` exige
   * terminación null fuera de TARJETA_CORP (antes un EFECTIVO con
   * terminación reventaba en 500).
   */
  /**
   * Cuenta de donde salió el pago (invariante 98): tiene que existir y estar
   * ACTIVA. 400 con code estable; el panel y la app pintan el texto tal cual.
   */
  private async validarCuentaBancaria(id: string): Promise<void> {
    const { data, error } = await this.supabase.service
      .from('cuenta_bancaria')
      .select('id, alias, activa')
      .eq('id', id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) {
      throw new BadRequestException({
        message: 'Esa cuenta bancaria no existe: elige otra de la lista.',
        error: 'CUENTA_BANCARIA_NO_EXISTE',
      });
    }
    if ((data as { activa?: boolean }).activa === false) {
      throw new BadRequestException({
        message: `La cuenta «${typeof (data as { alias?: unknown }).alias === 'string' ? (data as { alias: string }).alias : ''}» está dada de baja: elige otra.`,
        error: 'CUENTA_BANCARIA_INACTIVA',
      });
    }
  }

  private async sellarTarjetaTerminacion(args: {
    medioPago: string | null | undefined;
    explicita: string | null | undefined;
    valorIa: unknown;
    capturaId: string | null | undefined;
  }): Promise<string | null> {
    const previa = terminacionPrevia(
      args.medioPago,
      args.explicita,
      args.valorIa,
    );
    if (!previa.buscarAsignada || !args.capturaId) return previa.terminacion;
    const { data: tj } = await this.supabase.service
      .from('tarjeta_corporativa')
      .select('terminacion')
      .eq('usuario_id', args.capturaId)
      .eq('activa', true)
      .order('updated_at', { ascending: false })
      .limit(1);
    return (tj?.[0]?.terminacion as string | undefined) ?? null;
  }

  private async avisoAvionDistintoAlTramo(
    aeronaveIdExplicita: string | undefined,
    tramo: TramoGastoRef | null,
  ): Promise<string | null> {
    if (
      !aeronaveIdExplicita ||
      !tramo?.aeronave_id ||
      tramo.aeronave_id === aeronaveIdExplicita
    ) {
      return null;
    }
    const { data: elegida } = await this.supabase.service
      .from('aeronave')
      .select('matricula')
      .eq('id', aeronaveIdExplicita)
      .maybeSingle();
    const matEleg = (elegida?.matricula as string | undefined) ?? 'otro avión';
    const matTramo = tramo.matricula ?? 'otro avión';
    return `${AVISO_AVION_TRAMO_PREFIX}${matEleg} pero el tramo ${tramo.tramo} lo voló ${matTramo}: en balance y reparto cuenta al avión del tramo — revisar`;
  }

  /**
   * CANDADO DE VENTANA anti-reintento (29-ago-2026, auditoría "ya lo había
   * guardado y no está"): SOLO para payloads sin llave de idempotencia y sin
   * folio (APKs viejos). Si el MISMO capturista tiene un gasto IDÉNTICO
   * (vuelo + monto + moneda + categoría + notas normalizadas) creado hace
   * menos de 90 s, el segundo insert es casi seguro el reintento del outbox
   * o un doble tap → 409 con el dato a la vista. Dos gastos reales seguidos
   * (dos taxis iguales) se distinguen cambiando la nota o esperando.
   * Consulta caída = no frenar (best-effort; el candado real futuro es la
   * llave).
   */
  private async assertNoCapturaRepetida(
    dto: CreateGastoDto,
    capturaId: string,
    notasFinales: string | null,
    aeronaveId: string | null,
  ): Promise<void> {
    const desde = new Date(Date.now() - 90_000).toISOString();
    let q = this.supabase.service
      .from('gasto')
      .select('id, created_at, notas')
      .eq('usuario_captura_id', capturaId)
      .eq('categoria', dto.categoria)
      .eq('moneda', dto.moneda)
      .eq('monto', dto.monto)
      .gte('created_at', desde)
      .order('created_at', { ascending: false })
      .limit(5);
    q = dto.vuelo_id ? q.eq('vuelo_id', dto.vuelo_id) : q.is('vuelo_id', null);
    // El avión sellado también debe coincidir (un reintento hereda el mismo):
    // sin esto, una carga masiva con dos aviones al mismo monto chocaría.
    q = aeronaveId
      ? q.eq('aeronave_id', aeronaveId)
      : q.is('aeronave_id', null);
    const { data, error } = await q;
    if (error) return; // best-effort: no frenar capturas por una consulta caída
    const norm = (s: unknown): string =>
      String(s ?? '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
    const gemelo = (data ?? []).find(
      (g) => norm(g.notas) === norm(notasFinales),
    );
    if (!gemelo) return;
    const segundos = Math.max(
      1,
      Math.round(
        (Date.now() - new Date(gemelo.created_at as string).getTime()) / 1000,
      ),
    );
    this.logger.warn(
      `Captura repetida bloqueada: gasto idéntico ${gemelo.id as string} del mismo capturista hace ${segundos} s (sin client_request_id ni folio).`,
    );
    throw new ConflictException(
      `Parece la misma captura repetida (hace ${segundos} s). Si son dos gastos reales, cambia la nota o espera un momento.`,
    );
  }

  private async assertFolioTicketLibre(
    folio: string | null | undefined,
    excluirId?: string,
  ): Promise<void> {
    const norm = normalizarFolio(folio);
    if (!norm || norm.length < FOLIO_CANDADO_MIN) return;
    let q = this.supabase.service
      .from('gasto')
      .select(
        'id, fecha_gasto, monto, moneda, categoria, captura:usuario!usuario_captura_id(nombre)',
      )
      .eq('folio_ticket_norm', norm)
      .limit(1);
    if (excluirId) q = q.neq('id', excluirId);
    const { data, error } = await q;
    // Consulta caída: no frenar aquí — el índice único de la BD es el candado real.
    if (error) return;
    const dup = (data ?? [])[0] as
      | {
          fecha_gasto: string;
          monto: string;
          moneda: string;
          categoria: string;
          captura: { nombre?: string } | { nombre?: string }[] | null;
        }
      | undefined;
    if (!dup) return;
    const cap = Array.isArray(dup.captura) ? dup.captura[0] : dup.captura;
    throw new ConflictException(
      `El folio/remisión "${folio}" ya está capturado: gasto ${etiquetaCategoriaGasto(dup.categoria)} de $${Number(dup.monto).toFixed(2)} ${dup.moneda} con fecha ${dup.fecha_gasto}${cap?.nombre ? ` (capturó ${cap.nombre})` : ''}. Es el mismo pago dos veces — si de verdad es otro ticket, corrige el folio.`,
    );
  }

  private async looksLikeDuplicate(dto: CreateGastoDto): Promise<boolean> {
    const base = new Date(`${dto.fecha_gasto}T00:00:00Z`);
    if (Number.isNaN(base.getTime())) return false;
    const dias = dto.proveedor_id ? DUP_DAYS : DUP_DAYS_SIN_PROVEEDOR;
    const lo = new Date(base);
    lo.setUTCDate(lo.getUTCDate() - dias);
    const hi = new Date(base);
    hi.setUTCDate(hi.getUTCDate() + dias);
    const iso = (d: Date) => d.toISOString().slice(0, 10);

    let q = this.supabase.service
      .from('gasto')
      .select('id')
      .eq('moneda', dto.moneda)
      .eq('monto', dto.monto)
      .gte('fecha_gasto', iso(lo))
      .lte('fecha_gasto', iso(hi))
      .limit(1);
    q = dto.proveedor_id
      ? q.eq('proveedor_id', dto.proveedor_id)
      : q.eq('categoria', dto.categoria);
    const { data, error } = await q;
    if (error) return false; // la detección no debe bloquear la captura
    return (data ?? []).length > 0;
  }

  /**
   * Sugiere a qué vuelo corresponde una carga de combustible según la
   * aeronave (matrícula) y el momento de la carga:
   *  - si la carga cae dentro de la ventana del vuelo (en ruta) → ese vuelo;
   *  - si no → la SIGUIENTE salida de esa aeronave (la carga de las 6 pm
   *    "previene" el siguiente vuelo, aunque sea días después).
   * Devuelve el sugerido + candidatos cercanos para confirmar/cambiar.
   */
  async sugerirVuelo(aeronaveId: string, fechaHoraIso: string) {
    const t = new Date(fechaHoraIso).getTime();
    if (!Number.isFinite(t)) {
      throw new BadRequestException('fecha_hora inválida (usa ISO 8601)');
    }
    const desde = new Date(t - 7 * 86_400_000).toISOString();
    const hasta = new Date(t + 14 * 86_400_000).toISOString();

    // Los CANCELADOS entran al universo (28-ago): una carga hecha para un
    // vuelo que luego se canceló (o que voló a recoger y regresó ferry) es
    // gasto real de ese vuelo. Abajo NO se proponen como "siguiente salida":
    // un vuelo que ya no va no se "previene".
    const { data, error } = await this.supabase.service
      .from('vuelo')
      .select(
        'id, folio, origen_iata, destino_iata, estado, fecha_vuelo, fecha_traslado_final, aeronave_id, escalas:escala(aeronave_id, fecha_salida_plan, hora_salida, hora_llegada)',
      )
      .not('fecha_vuelo', 'is', null)
      .gte('fecha_vuelo', desde)
      .lte('fecha_vuelo', hasta)
      .order('fecha_vuelo', { ascending: true })
      .limit(100);
    if (error) throw new Error(error.message);

    interface LegRow {
      aeronave_id: string | null;
      fecha_salida_plan: string | null;
      hora_salida: string | null;
      hora_llegada: string | null;
    }
    const ms = (v: string | null) => (v ? new Date(v).getTime() : null);

    const deAvion = (data ?? [])
      .map((v) => {
        const escalas = ((v.escalas as LegRow[] | null) ?? []).filter(
          (e) =>
            e.aeronave_id === aeronaveId ||
            (e.aeronave_id == null && v.aeronave_id === aeronaveId),
        );
        const esDeAvion = v.aeronave_id === aeronaveId || escalas.length > 0;
        if (!esDeAvion) return null;
        const salidas = escalas
          .map((e) => ms(e.fecha_salida_plan))
          .filter((x): x is number => x != null);
        const llegadas = escalas
          .map((e) => ms(e.hora_llegada))
          .filter((x): x is number => x != null);
        const inicio = salidas.length
          ? Math.min(...salidas)
          : (ms(v.fecha_vuelo as string) ?? t);
        const fin = Math.max(
          ms(v.fecha_traslado_final as string | null) ?? inicio,
          salidas.length ? Math.max(...salidas) : inicio,
          llegadas.length ? Math.max(...llegadas) : inicio,
        );
        return { v, inicio, fin };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    const VENTANA_ANTES_MS = 3 * 3_600_000; // carga previa al primer despegue
    const VENTANA_DESPUES_MS = 2 * 3_600_000; // carga justo al cerrar el vuelo

    const toItem = (c: (typeof deAvion)[number]) => ({
      vuelo_id: c.v.id as string,
      folio: c.v.folio as number,
      origen_iata: c.v.origen_iata as string,
      destino_iata: c.v.destino_iata as string,
      estado: c.v.estado as string,
      fecha_vuelo: c.v.fecha_vuelo as string,
    });

    // 1) Carga en ruta: cae dentro de la ventana del vuelo (o va en el aire).
    //    Si un CANCELADO y un vuelo vivo se traslapan (cancelaron el de la
    //    mañana y el avión salió a otro chárter), gana el vivo: el cancelado
    //    solo se sugiere cuando es el único cuya ventana contiene la carga.
    const dentro = (c: (typeof deAvion)[number]) =>
      (t >= c.inicio - VENTANA_ANTES_MS && t <= c.fin + VENTANA_DESPUES_MS) ||
      (c.v.estado === 'EN_VUELO' && t >= c.inicio - VENTANA_ANTES_MS);
    const enRuta =
      deAvion.find((c) => c.v.estado !== 'CANCELADO' && dentro(c)) ??
      deAvion.find(dentro);
    // 2) Previno: la siguiente salida de la aeronave después de la carga.
    //    Un CANCELADO no es una salida por venir (ver arriba); sí puede ser
    //    "en ruta" o "anterior" y siempre aparece entre los candidatos.
    const siguiente = deAvion
      .filter((c) => c.inicio >= t && c.v.estado !== 'CANCELADO')
      .sort((a, b) => a.inicio - b.inicio)[0];
    // 3) Fallback: el vuelo más cercano hacia atrás.
    const anterior = deAvion
      .filter((c) => c.inicio < t)
      .sort((a, b) => b.inicio - a.inicio)[0];

    const elegido = enRuta ?? siguiente ?? anterior ?? null;
    const razon = enRuta
      ? 'EN_RUTA'
      : siguiente
        ? 'SIGUIENTE_SALIDA'
        : anterior
          ? 'VUELO_ANTERIOR'
          : null;

    const candidatos = deAvion
      .slice()
      .sort((a, b) => Math.abs(a.inicio - t) - Math.abs(b.inicio - t))
      .slice(0, 5)
      .map(toItem);

    return {
      sugerido: elegido ? { ...toItem(elegido), razon } : null,
      candidatos,
    };
  }

  /**
   * Permiso TEMPORAL "sin límite de tiempo" (1-sep-2026, caso Luis Cáceres):
   * `usuario.gastos_sin_limite_hasta` (timestamptz) exime al usuario de campo
   * de los candados de TIEMPO de gastos (ventana semanal de edición, candado
   * de captura semanal y candado de reposición de caja chica) mientras
   * `now() < hasta` — p.ej. Luis capturando el fin de semana atrasado el
   * 1-sep. Los candados de PROPIEDAD (solo sus gastos) y de CONCILIADO con el
   * banco se CONSERVAN: el permiso relaja el "cuándo", nunca el "qué".
   * Expira solo (null o pasado = regla normal); la oficina lo pone/renueva
   * directo en la columna. Select puntual sin caché: se consulta solo al
   * capturar/corregir y así la revocación surte efecto inmediato.
   */
  private async sinLimiteVigente(userId: string): Promise<boolean> {
    if (!userId) return false;
    const { data } = await this.supabase.service
      .from('usuario')
      .select('gastos_sin_limite_hasta')
      .eq('id', userId)
      .maybeSingle();
    // Error o sin fila → sin permiso (fail-closed a la regla normal).
    const hasta = data?.gastos_sin_limite_hasta as string | null | undefined;
    if (!hasta) return false;
    const ms = Date.parse(hasta);
    return Number.isFinite(ms) && ms > Date.now();
  }

  /**
   * Cargos del banco ligados a un gasto (14-sep-2026, pagos parciales: un
   * gasto puede tener VARIOS `movimiento_bancario`). Mientras exista aunque
   * sea UNO, el monto/moneda/medio del gasto y su baja quedan bajo candado:
   * cambiarlos descuadraría una conciliación ya hecha (y la baja dejaría el
   * movimiento "conciliado" apuntando a nada, FK `set null`).
   * Un fallo de lectura LANZA (fail-closed): nunca se abre el candado por un
   * error de BD.
   */
  /**
   * ¿El PATCH toca de verdad el dinero que cruzó con el banco
   * (`monto` / `moneda` / `medio_pago`)? Reenviar el MISMO valor no es
   * tocarlo: el diálogo del panel manda esos tres campos siempre, y sin
   * esta comparación un gasto con cargos ligados no se podría ni
   * reclasificar ni ligar a un vuelo (lo que la regla del 14-sep-2026
   * deja explícitamente libre). Reclasificar entre «Comisión del vendedor
   * (VuelaTour)» y «Comisión del vendedor (avión)» con vuelo está permitido
   * aun conciliado (13-oct-2026, invariante 61): el banco no se toca.
   * Sin la fila vigente a la mano se responde `true` (fail-closed: mejor
   * pedir desvincular de más que descuadrar una conciliación).
   */
  private cambiaDineroDelGasto(
    dto: UpdateGastoDto,
    actual: {
      monto?: unknown;
      moneda?: string;
      medio_pago?: string | null;
    } | null,
  ): boolean {
    const tocaDinero =
      dto.monto !== undefined ||
      dto.moneda !== undefined ||
      dto.medio_pago !== undefined;
    if (!tocaDinero) return false;
    if (!actual) return true;
    const centavos = (v: unknown): number | null => {
      const n = Number(v);
      return Number.isFinite(n) ? Math.round(n * 100) : null;
    };
    if (dto.monto !== undefined) {
      const nuevo = centavos(dto.monto);
      const viejo = centavos(actual.monto);
      if (nuevo === null || viejo === null || nuevo !== viejo) return true;
    }
    if (dto.moneda !== undefined && dto.moneda !== actual.moneda) return true;
    if (dto.medio_pago !== undefined && dto.medio_pago !== actual.medio_pago)
      return true;
    return false;
  }

  private async cargosBancariosDe(gastoId: string): Promise<number> {
    // 1 cargo ↔ N gastos (2-oct-2026): con la puente, CUALQUIER parte cuenta
    // (también la de un cargo que paga varios gastos, cuyo `gasto_id`
    // espejo es null). El contrato del 409 (`movimientos_ligados`) no cambia.
    if (await partesDisponibles(this.supabase.service)) {
      const { count, error } = await this.supabase.service
        .from('movimiento_bancario_gasto')
        .select('movimiento_id', { count: 'exact', head: true })
        .eq('gasto_id', gastoId);
      if (error) throw new Error(error.message);
      return count ?? 0;
    }
    const { count, error } = await this.supabase.service
      .from('movimiento_bancario')
      .select('id', { count: 'exact', head: true })
      .eq('gasto_id', gastoId);
    if (error) throw new Error(error.message);
    return count ?? 0;
  }

  /**
   * 400 ESTRUCTURADO `GASTO_REQUIERE_VUELO` (mismo `message`/`details` para el
   * candado del PILOTO —categorías del vuelo— y el de TODOS los roles —las
   * dos del pago al vendedor, invariantes 31 y 61—). El mensaje nombra la
   * etiqueta de la categoría («Comisión del vendedor (avión)» o «Comisión
   * del vendedor (VuelaTour)»). La app lo distingue por `error`.
   */
  private errorGastoRequiereVuelo(
    categoria: string | null | undefined,
  ): BadRequestException {
    return new BadRequestException({
      message: `Esta categoría es del vuelo: elige el vuelo. «${etiquetaCategoriaGasto(categoria)}» siempre se registra con el vuelo al que pertenece.`,
      error: 'GASTO_REQUIERE_VUELO',
      details: {
        categoria,
        categoria_label: etiquetaCategoriaGasto(categoria),
        destino: destinoCategoriaGasto(categoria),
      },
    });
  }

  /**
   * Errores de BD del insert/update ligados a la COMISIÓN DEL VENDEDOR
   * (28-sep-2026; las DOS categorías desde el 13-oct-2026, invariante 61):
   * nunca 500 ni el 409 genérico del CHECK.
   *  - 22P02 del enum sin la migración de SU categoría (20260928000001,
   *    20261013000003 o —COMISARIATO, invariante 63— 20261013000001) ⇒ 400
   *    legible (cinturón: `mensajeCategoriaSinMigracion` cubre TODO valor de
   *    `MIGRACION_DE_CATEGORIA`, con el literal entre comillas dobles). El
   *    23514 de abajo sigue siendo SOLO de los CHECK de la comisión.
   *  - 23514 de cualquiera de los dos CHECK «exige vuelo» (respaldo de BD de
   *    la regla del API; p. ej. una carrera que desligó el vuelo) ⇒ el mismo
   *    400 `GASTO_REQUIERE_VUELO` del formulario, con la categoría que nombra
   *    el CHECK (`categoriaDeCheckExigeVuelo`) — NO la del dto: en un PATCH
   *    que solo quita el vuelo, `categoria` viene undefined.
   */
  private lanzarErrorComisionVendedor(
    error: { code?: string | null; message?: string | null },
    categoria: string | null | undefined,
  ): void {
    const sinEnum = mensajeCategoriaSinMigracion(error, categoria);
    if (sinEnum) throw new BadRequestException(sinEnum);
    const cat = categoriaDeCheckExigeVuelo(error);
    if (cat) throw this.errorGastoRequiereVuelo(cat);
  }

  /** Texto único del candado: «Este gasto tiene N cargos del banco ligados…». */
  private mensajeCargosLigados(n: number, accion: string): string {
    return n === 1
      ? `Este gasto tiene 1 cargo del banco ligado; desvincúlalo en Conciliación antes de ${accion}.`
      : `Este gasto tiene ${n} cargos del banco ligados; desvincúlalos en Conciliación antes de ${accion}.`;
  }

  /**
   * Regla SEMANAL (audio del equipo, 1-sep-2026 — sustituye la ventana de N
   * días): el CAPTURISTA (piloto/mecánico/visitante) corrige o borra su gasto
   * mientras hoy ≤ domingo de la semana de CAPTURA (lunes→domingo, pared
   * Cancún) + días de gracia (`dias_gracia_gastos_semana`, default 1 = hasta
   * el lunes siguiente; lo capturado en lunes de gracia pertenece a la semana
   * nueva → editable hasta SU lunes) — y solo si aún no está conciliado ni
   * entró ya a una REPOSICIÓN de su caja chica. Después, únicamente oficina.
   * Lanza si no cumple.
   *
   * `capturadoEn` (10-sep-2026, app sin internet): momento REAL en que el
   * capturista hizo la corrección/baja (ISO con zona). Cuando viene y es ≤
   * ahora, la semana se evalúa contra ESE día Cancún y no contra el de la
   * llegada al servidor — una corrección del domingo subida el martes por
   * el outbox sigue siendo válida. Los rechazos llevan `code` (la app decide
   * sin regex): GASTO_AJENO (403), GASTO_CONCILIADO (409),
   * GASTO_EN_REPOSICION (409), GASTO_FUERA_DE_VENTANA (403).
   */
  async assertOwnEnVentana(
    id: string,
    userId: string,
    capturadoEn?: string,
    // GASTOS POR PAGAR (19-oct-2026, invariante 93): `marcarPagado` = el
    // PATCH es EXCLUSIVAMENTE «marcar pagado» (`esPatchSoloMarcarPagado`).
    // Si el gasto vigente está por pagar, se SALTA la ventana semanal de
    // CORRECCIÓN (el piloto captura el lunes lo que paga el sábado de la otra
    // semana). Dueño y conciliado aplican igual; la semana de la fecha nueva
    // la exige `update()` (`assertCapturaEnSemana`, medida con el sello).
    // `porPagar` = el `por_pagar` CRUDO del PATCH (cualquier PATCH): decide
    // si el gasto entra al libro de caja chica (revisión P7, abajo).
    opts: {
      marcarPagado?: boolean;
      fechaPago?: string | null;
      porPagar?: boolean | null;
    } = {},
  ): Promise<void> {
    // 400 si el sello viene mal ANTES de tocar nada (misma regla del alta).
    const sello = resolverSelloCorreccion(capturadoEn);
    const gasto = await this.findById(id);
    if (gasto.usuario_captura_id !== userId) {
      throw new ForbiddenException({
        message: 'Solo puedes corregir gastos capturados por ti.',
        error: 'GASTO_AJENO',
      });
    }
    const hoy = hoyCancun();
    // RÉPLICA de un «Ya lo pagué» que ya se aplicó (revisión P6: respuesta
    // perdida ⇒ el outbox reenvía el MISMO cuerpo): no cambiaría nada, así
    // que no hay ventana ni candado que evaluar. Va ANTES del candado de
    // conciliado (2.ª pasada de la revisión): marcar pagado dispara el
    // auto-cruce (P14a) y el banco —o la oficina en Conciliación— puede
    // ligarlo entre los dos envíos; el PATCH mínimo no escribe nada. Un
    // 403/409 aquí la app lo toma como determinista y marcaba FALLIDO un
    // pago que sí quedó.
    if (
      opts.marcarPagado === true &&
      esReplicaMarcarPagado({
        porPagarEnviado: false,
        fechaEnviada: opts.fechaPago,
        vigente: gasto,
        hoy,
      })
    ) {
      return;
    }
    if (gasto.conciliado === true) {
      throw new ConflictException({
        message:
          'Este gasto ya está conciliado con el banco; pide el ajuste a oficina.',
        error: 'GASTO_CONCILIADO',
      });
    }
    // Permiso temporal sin límite (caso Luis, 1-sep): salta SOLO los candados
    // de TIEMPO que siguen (reposición de caja chica y semana de edición).
    // Dueño y conciliado ya se validaron arriba y aplican a toda escritura
    // (solo la réplica, que no escribe nada, sale antes del conciliado).
    if (await this.sinLimiteVigente(userId)) return;
    const diaVigente = String(gasto.fecha_gasto ?? '').slice(0, 10);
    const vigPorPagar = (gasto as { por_pagar?: unknown }).por_pagar === true;
    const soloMarcarPagado = opts.marcarPagado === true && vigPorPagar;
    // ¿Este PATCH lo marca pagado (mínimo o con más llaves)? Con él entra
    // al libro de caja chica con la fecha REAL del pago.
    const marcaPagado =
      vigPorPagar && (opts.marcarPagado === true || opts.porPagar === false);
    // Candado "ya repuesto" (1-sep): un gasto EFECTIVO cuya fecha quedó
    // cubierta por la ÚLTIMA reposición de la caja chica del capturista ya
    // está saldado — tocarlo descuadraría un corte que ya se pagó, aunque
    // siga dentro de la ventana de días. Revisión P7 (invariante 93): un por
    // pagar VIGENTE está FUERA del libro (no entró a ningún corte), así que
    // corregirlo o borrarlo sin marcarlo pagado no choca; al marcarlo
    // pagado se mide la fecha REAL del pago, con un texto que no dice «ya
    // entró» (code `GASTO_EN_REPOSICION` de siempre).
    if (
      gasto.medio_pago === MedioPago.EFECTIVO &&
      (marcaPagado || !porPagarVigente(gasto, hoy))
    ) {
      const ultima = await this.cajaChica.ultimaReposicionDe(
        gasto.usuario_captura_id as string,
        gasto.moneda as string,
      );
      const diaGasto = marcaPagado
        ? fechaMarcarPagado(opts.fechaPago, diaVigente, hoy)
        : diaVigente;
      // La MISMA regla con la que el libro ordena (`saldadoPorReposicion`,
      // 27-oct-2026): fecha anterior ⇒ ya repuesto; el MISMO día decide el
      // orden de captura — un gasto del día de la reposición capturado
      // DESPUÉS de registrarla sigue pendiente y se puede corregir.
      if (
        ultima &&
        diaGasto &&
        saldadoPorReposicion(
          {
            fecha: diaGasto,
            created_at: (gasto.created_at as string | null) ?? null,
          },
          ultima,
        )
      ) {
        throw new ConflictException({
          message: marcaPagado
            ? mensajeFechaPagoYaRepuesta(diaGasto, ultima.fecha)
            : 'Este gasto ya entró a una reposición de tu caja chica; pide el ajuste a oficina.',
          error: 'GASTO_EN_REPOSICION',
        });
      }
    }
    // Marcar pagado un gasto por pagar NO está acotado a la semana de
    // CORRECCIÓN (invariante 93).
    if (soloMarcarPagado) return;
    // Semana de edición: la semana (lunes→domingo, pared Cancún) es la de la
    // CAPTURA (created_at) + días de gracia. Cálculo en el helper puro
    // `semana-gastos.util` (patrón en-CA + T12:00:00Z, con spec propio).
    // "Hoy" = el día del sello de la corrección si viene (≤ ahora), si no el
    // día de llegada al servidor.
    const gracia = graciaSaneada(
      await this.configuracion.numero(CONFIG_DIAS_GRACIA_GASTOS_SEMANA, 1),
    );
    const capturado = diaCancun(gasto.created_at as string);
    if (diaReferenciaVentana(sello) > limiteEdicion(capturado, gracia)) {
      throw new ForbiddenException({
        message:
          gracia === 1
            ? 'Los gastos solo se corrigen dentro de su semana (hasta el lunes siguiente). Pide el ajuste a oficina.'
            : gracia === 0
              ? 'Los gastos solo se corrigen dentro de su semana (lunes a domingo). Pide el ajuste a oficina.'
              : `Los gastos solo se corrigen dentro de su semana (hasta ${gracia} días después del domingo). Pide el ajuste a oficina.`,
        error: 'GASTO_FUERA_DE_VENTANA',
      });
    }
  }

  /**
   * Capturas de CAMPO (piloto/mecánico/visitante): la fecha del gasto no
   * puede estar a más de 120 días atrás ni a más de 1 día a futuro (hora
   * Cancún). La OFICINA tiene su propia banda, más ancha (auditoría 29-ago:
   * dos gastos con año 2025 quedaron fuera de TODOS los cortes): más de
   * 365 días atrás o más de 30 días a futuro se rechaza con 400 — salvo
   * `permitir_fecha_antigua === true` (carga histórica deliberada).
   */
  private assertFechaRazonable(
    fecha: string | undefined,
    rol?: Rol,
    permitirAntigua = false,
    // GASTOS POR PAGAR (19-oct-2026, invariante 93): con la migración el
    // tope de CAMPO es `fechaMaxGasto` (max(fin de mes, mañana)); sin ella,
    // mañana con el texto de siempre. La oficina no cambia (+30).
    conPorPagar = false,
  ): void {
    if (!fecha) return;
    const esCampo = esRolCampo(rol);
    const hoy = new Date().toLocaleDateString('en-CA', {
      timeZone: 'America/Cancun',
    });
    const dia = fecha.slice(0, 10);
    const ms = Date.parse(`${dia}T12:00:00Z`) - Date.parse(`${hoy}T12:00:00Z`);
    if (!Number.isFinite(ms)) return;
    const dias = Math.round(ms / 86_400_000);
    const bonita = fechaBonita(dia);
    if (esCampo) {
      if (conPorPagar && dia > fechaMaxGasto(hoy, rol, true)) {
        throw new BadRequestException(mensajeFechaDespuesDeFinDeMes(dia, hoy));
      }
      if (!conPorPagar && dias > 1) {
        throw new BadRequestException(
          `La fecha del gasto (${bonita}) está en el futuro: revísala antes de guardar.`,
        );
      }
      if (dias < -120) {
        throw new BadRequestException(
          `La fecha del gasto (${bonita}) es de hace más de 4 meses: revisa el AÑO del ticket antes de guardar (¿es ${hoy.slice(0, 4)}?).`,
        );
      }
      return;
    }
    // Oficina: banda ancha pero con tope — el "año equivocado" (2025 en un
    // ticket de 2026) es el error real que esconde gastos de los cortes.
    if (permitirAntigua) return;
    if (dias > 30) {
      throw new BadRequestException(
        `La fecha del gasto (${bonita}) está a más de 30 días en el futuro: revisa el AÑO/mes antes de guardar.`,
      );
    }
    if (dias < -365) {
      throw new BadRequestException(
        `La fecha del gasto (${bonita}) es de hace más de un año: casi siempre es el AÑO equivocado del ticket (¿es ${hoy.slice(0, 4)}?). Si de verdad es una carga histórica, marca "permitir fecha antigua".`,
      );
    }
  }

  /**
   * Regla SEMANAL de CAPTURA (audio del equipo, 1-sep-2026): un rol de CAMPO
   * (piloto/mecánico/visitante) solo captura gastos de su semana en curso
   * (lunes→domingo, pared Cancún); en los primeros `dias_gracia_gastos_semana`
   * días de la semana (default 1 = el lunes) todavía acepta la semana pasada.
   * La OFICINA queda exenta (captura de vuelos pasados, cargas masivas e
   * históricas van por ahí). Vive junto a `assertFechaRazonable`: aquella
   * acota el disparate (año equivocado), esta acota la semana operativa.
   * Un permiso temporal `gastos_sin_limite_hasta` vigente (caso Luis, 1-sep)
   * también exenta al capturista de campo mientras dure.
   */
  private async assertCapturaEnSemana(
    fecha: string | undefined,
    rol?: Rol,
    userId?: string,
    // GASTOS POR PAGAR (revisión P5, invariante 93): «Ya lo pagué» que la app
    // encoló sin señal y el outbox sube días después se mide contra el día
    // Cancún de SU sello (`diaReferenciaVentana`, ya acotado a ≤ ahora), la
    // misma «ventana justa» B3 de `assertOwnEnVentana`. Omitido = hoy.
    hoyRef?: string,
  ): Promise<void> {
    const esCampo =
      rol === Rol.PILOTO || rol === Rol.MECANICO || rol === Rol.VISITANTE;
    if (!esCampo || !fecha) return;
    const dia = fecha.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) return; // formato lo valida el DTO
    // Permiso temporal sin límite: exento del candado semanal mientras dure.
    if (userId && (await this.sinLimiteVigente(userId))) return;
    const gracia = graciaSaneada(
      await this.configuracion.numero(CONFIG_DIAS_GRACIA_GASTOS_SEMANA, 1),
    );
    if (dia < limiteCapturaMin(hoyRef ?? hoyCancun(), gracia)) {
      throw new BadRequestException(
        gracia === 1
          ? 'Los gastos se capturan dentro de su semana (lunes a domingo). El lunes aún puedes capturar los de la semana pasada; después ya solo los de la semana en curso.'
          : gracia === 0
            ? 'Los gastos se capturan dentro de su semana (lunes a domingo). Los de semanas pasadas los captura la oficina.'
            : `Los gastos se capturan dentro de su semana (lunes a domingo). En los primeros ${gracia} días de la semana aún puedes capturar los de la semana pasada; después ya solo los de la semana en curso.`,
      );
    }
  }

  async update(
    id: string,
    dto: UpdateGastoDto,
    userId: string,
    rol?: Rol,
    // FECHA DEL PAGO desde Conciliación (14-oct-2026, invariante 74):
    // `cambiarFechaGasto` escribe por aquí con `{ autoCruce: false }`. Es
    // INTERNO y va AL FINAL: el PATCH general (el controller) no lo pasa y
    // su conducta, auto-cruce incluido, es la de siempre.
    opciones: { autoCruce?: boolean } = {},
  ) {
    // UNIDAD DE NEGOCIO (invariante 153): se cambia SOLO por su ruta
    // (`PATCH :id/unidad`, con sus candados). Un PATCH que la traiga
    // (PartialType la hereda) rebota antes de tocar nada; null = ausente.
    if (dto.unidad_negocio != null) {
      throw new BadRequestException({
        message: `La unidad del gasto se cambia con «Mover a ${NOMBRE_TIENDA}» o «Regresar a VuelaTour».`,
        error: 'UNIDAD_POR_SU_RUTA',
      });
    }
    delete dto.unidad_negocio;
    // La entrada a Inventario/Tienda es cosa del ALTA (invariante 57): un
    // PATCH que la traiga (PartialType la hereda) rebota con código estable.
    if ((dto as { inventario?: unknown }).inventario !== undefined) {
      throw new BadRequestException({
        message: MENSAJE_SOLO_AL_CREAR,
        error: CODIGO_INVENTARIO.SOLO_AL_CREAR,
      });
    }
    // Los cargos del banco se vinculan AL CREAR (invariante 76): un PATCH que
    // traiga la llave (PartialType la hereda) rebota antes de tocar nada.
    if (
      (dto as { conciliar_con_movimientos?: unknown })
        .conciliar_con_movimientos !== undefined
    ) {
      throw new BadRequestException({
        message: MENSAJE_CONCILIAR_SOLO_AL_CREAR,
        error: 'CONCILIAR_SOLO_AL_CREAR',
      });
    }
    // Control de versión (10-sep-2026, B1): `if_updated_at` NO es columna;
    // se aplica como CAS en el UPDATE final (0 filas ⇒ 409 CONFLICTO_VERSION).
    const ifUpdatedAt = dto.if_updated_at;
    delete dto.if_updated_at;
    // Sello de la CORRECCIÓN (B3): 400 si viene mal; la línea de bitácora
    // solo cuando llegó tarde (> 2 min). La columna capturado_en NO se toca.
    const selloCorreccion = resolverSelloCorreccion(dto.capturado_en);
    const lineaSello = lineaSelloCorreccion('Corrección', selloCorreccion);
    // GASTOS «POR PAGAR» (19-oct-2026, invariante 93). `null` = ausente. La
    // sonda solo se consulta si el PATCH trae `por_pagar` o `fecha_gasto`;
    // sin la migración `true` ⇒ 503 y `false` se ignora (todo como 0.0.94).
    // Con ella se decide contra el gasto VIGENTE, ANTES de las reglas de
    // fecha (así «marcar pagado» pasa por las MISMAS que un cambio de fecha):
    //  - marcar pagado (vigente por pagar + `false`): fecha final = la
    //    enviada ?? (vigente > hoy ? hoy : vigente); > hoy ⇒ 400; si cambia,
    //    va a `dto.fecha_gasto` (mes cerrado, semana, auto-cruce) y la hora de
    //    la carga se mueve a la misma hora de pared del día nuevo;
    //  - `true` (re-programar): solo sin conciliar (409 GASTO_CONCILIADO);
    //  - RÉPLICA de un «marcar pagado» ya aplicado (revisión P6): la fila
    //    tal cual, sin escribir; también si el banco lo concilió entre los
    //    dos envíos (2.ª pasada: va ANTES de la rama del conciliado, que
    //    dejaba la MISMA fecha para el CAS ⇒ 409 CONFLICTO_VERSION);
    //  - CONCILIADO (revisión P9): la bandera no se toca; mover la fecha a
    //    futuro ⇒ 409 GASTO_CONCILIADO;
    //  - si no: `porPagarFinal` (una fecha > hoy lo pone por pagar solo).
    if (dto.por_pagar === null) delete dto.por_pagar;
    const conPorPagar =
      dto.por_pagar !== undefined || dto.fecha_gasto !== undefined
        ? await porPagarDisponible(this.supabase.service)
        : false;
    if (!conPorPagar && dto.por_pagar !== undefined) {
      if (dto.por_pagar === true) throw errorPorPagarNoDisponible();
      delete dto.por_pagar;
    }
    let porPagarEscribir: boolean | undefined;
    // Este PATCH marca pagado un gasto por pagar (semana medida con el sello).
    let marcandoPagado = false;
    // Reenvío de un «marcar pagado» que ya quedó (nada que escribir).
    let replicaPagado = false;
    if (conPorPagar) {
      const hoyPP = hoyCancun();
      const vig = (await this.findById(id)) as {
        por_pagar?: boolean | null;
        conciliado?: boolean | null;
        fecha_gasto?: string | null;
        fecha_hora_carga?: string | null;
      };
      const vigPorPagar = vig.por_pagar === true;
      const vigFecha = String(vig.fecha_gasto ?? '').slice(0, 10);
      if (esMarcarPagado(dto, vig)) {
        marcandoPagado = true;
        const fechaPago = fechaMarcarPagado(dto.fecha_gasto, vigFecha, hoyPP);
        if (fechaPago > hoyPP) {
          throw new BadRequestException({
            message: MENSAJE_POR_PAGAR_FECHA_FUTURA,
            error: CODIGO_POR_PAGAR_FECHA_FUTURA,
            details: { fecha_gasto: fechaPago, hoy: hoyPP },
          });
        }
        if (fechaPago !== vigFecha) {
          dto.fecha_gasto = fechaPago;
          if (dto.fecha_hora_carga === undefined) {
            const fhc = fechaHoraCargaAlDia(vig.fecha_hora_carga, fechaPago);
            if (fhc) dto.fecha_hora_carga = fhc;
          }
        } else if (dto.fecha_gasto !== undefined) {
          // La misma fecha que ya tenía: no es un cambio de fecha.
          delete dto.fecha_gasto;
        }
        porPagarEscribir = false;
      } else if (dto.por_pagar === true) {
        if (vig.conciliado === true) {
          throw new ConflictException({
            message: MENSAJE_POR_PAGAR_CONCILIADO,
            error: 'GASTO_CONCILIADO',
          });
        }
        if (!vigPorPagar) porPagarEscribir = true;
      } else if (
        esReplicaMarcarPagado({
          porPagarEnviado: dto.por_pagar,
          fechaEnviada: dto.fecha_gasto,
          vigente: vig,
          hoy: hoyPP,
        })
      ) {
        // La misma fecha que ya tiene: no es un cambio de fecha (conciliado
        // o no: ni el candado de mes, ni la semana, ni el CAS la ven).
        delete dto.fecha_gasto;
        replicaPagado = true;
      } else if (vig.conciliado === true) {
        // CONCILIADO (revisión P9): el cargo del banco ES su pago. La bandera
        // no se toca por la puerta implícita (una fecha > hoy la ponía en
        // true sin que nadie lo pidiera y, al desvincular el cargo, el gasto
        // salía «por pagar»); moverle la fecha a FUTURO ⇒ 409 sin escribir.
        const fechaFinal = String(dto.fecha_gasto ?? vigFecha).slice(0, 10);
        if (fechaFinal !== vigFecha && fechaFinal > hoyPP) {
          throw new ConflictException({
            message: MENSAJE_FECHA_FUTURA_CONCILIADO,
            error: 'GASTO_CONCILIADO',
          });
        }
      } else {
        const d = porPagarFinal({
          fechaFinal: String(dto.fecha_gasto ?? vigFecha).slice(0, 10),
          hoy: hoyPP,
          enviado: dto.por_pagar,
          vigente: vigPorPagar,
        });
        if (!d.ok) throw new BadRequestException(d.error);
        if (d.por_pagar !== vigPorPagar) porPagarEscribir = d.por_pagar;
      }
    }
    delete dto.por_pagar;
    // RÉPLICA sin nada más que escribir (revisión P6): la fila tal cual, SIN
    // la línea del sello tardío y SIN el CAS (su `if_updated_at` es el de
    // ANTES del primer envío: daría 409 CONFLICTO_VERSION). Se decide por
    // VALOR: la clase del DTO puede traer llaves en `undefined`.
    if (
      replicaPagado &&
      Object.entries(dto).every(
        ([k, v]) =>
          v === undefined || k === 'capturado_en' || k === 'client_request_id',
      )
    ) {
      return this.findById(id);
    }
    if (dto.fecha_gasto !== undefined) {
      this.assertFechaRazonable(
        dto.fecha_gasto,
        rol,
        dto.permitir_fecha_antigua === true,
        conPorPagar,
      );
      // Mover la fecha a una semana ya cerrada equivale a capturar en ella:
      // mismo candado semanal que en el alta (oficina exenta y permiso
      // temporal `gastos_sin_limite_hasta` también). Al MARCAR PAGADO la
      // semana se mide con el día del sello de la corrección (revisión P5):
      // un «Ya lo pagué» del sábado que el outbox sube el martes sigue
      // valiendo con la fecha REAL del pago.
      await this.assertCapturaEnSemana(
        dto.fecha_gasto,
        rol,
        userId,
        marcandoPagado ? diaReferenciaVentana(selloCorreccion) : undefined,
      );
    }
    // «TUA incluida en este gasto» (13-oct-2026, invariante 66): campo de
    // OFICINA (un rol de campo la pierde, jamás un 400) y detrás de la
    // sonda: sin la migración un NÚMERO es 409 y un null se omite. Va ANTES
    // de `camposNegocio`: un PATCH de campo que solo la trae no escribe nada.
    const esCampo =
      rol === Rol.PILOTO || rol === Rol.MECANICO || rol === Rol.VISITANTE;
    if (esCampo) delete dto.tua_incluida;
    const conTua = await tuaIncluidaDisponible(this.supabase.service);
    if (dto.tua_incluida !== undefined && !conTua) {
      if (dto.tua_incluida !== null) {
        throw new ConflictException({
          message: MENSAJE_TUA_INCLUIDA_NO_DISPONIBLE,
          error: CODIGO_TUA_INCLUIDA.NO_DISPONIBLE,
          details: { migracion: MIGRACION_TUA_INCLUIDA },
        });
      }
      delete dto.tua_incluida;
    }
    // Sin campos de negocio (solo sellos/llaves) no hay nada que escribir.
    const camposNegocio = Object.keys(dto).filter(
      (k) => k !== 'capturado_en' && k !== 'client_request_id',
    );
    if (
      camposNegocio.length === 0 &&
      !lineaSello &&
      porPagarEscribir === undefined
    )
      return this.findById(id);
    // Confirmación del panel (28-ago): sellar/retirar es acción EXPLÍCITA
    // del diálogo Verificar; si un rol de CAMPO vuelve a editar su gasto,
    // el sello se LIMPIA (la información cambió: oficina debe re-confirmar).
    const sello: Record<string, unknown> = {};
    if (dto.verificado === true) {
      sello.verificado_por = userId;
      sello.verificado_at = new Date().toISOString();
    } else if (dto.verificado === false) {
      sello.verificado_por = null;
      sello.verificado_at = null;
    } else if (
      rol === Rol.PILOTO ||
      rol === Rol.MECANICO ||
      rol === Rol.VISITANTE
    ) {
      sello.verificado_por = null;
      sello.verificado_at = null;
    }
    delete dto.verificado;
    const necesitaActual =
      dto.propina !== undefined ||
      dto.monto !== undefined ||
      dto.categoria !== undefined ||
      dto.vuelo_id !== undefined ||
      dto.aeronave_id !== undefined ||
      dto.escala_id !== undefined ||
      dto.moneda !== undefined ||
      // Candado de conciliación (14-sep-2026): se compara el valor NUEVO
      // contra el VIGENTE — reenviar el mismo medio no es tocarlo.
      dto.medio_pago !== undefined ||
      // Cuenta del pago (invariante 98): se compara contra la VIGENTE.
      dto.cuenta_bancaria_id !== undefined ||
      // La línea de bitácora se anexa a las notas VIGENTES.
      lineaSello !== null ||
      // Combustible del avión (invariante 43): se compara contra el VIGENTE.
      dto.tipo_combustible !== undefined ||
      // TUA de oficina (invariante 66): se valida sobre el estado FUSIONADO.
      dto.tua_incluida !== undefined ||
      // Pago de AFAC (invariante 90): se compara contra el VIGENTE.
      dto.es_pago_afac !== undefined ||
      // Pago al operador externo (invariante 110): contra el VIGENTE.
      dto.es_pago_operador_externo !== undefined ||
      // Pasar a TARJETA_CORP sin terminación: se conserva la que ya tenía
      // el gasto o se sella (voucher IA → tarjeta del capturador).
      (dto.medio_pago === MedioPago.TARJETA_CORP && !dto.tarjeta_terminacion);
    const actual = necesitaActual
      ? ((await this.findById(id)) as {
          monto?: unknown;
          propina?: unknown;
          categoria?: string;
          vuelo_id?: string | null;
          aeronave_id?: string | null;
          escala_id?: string | null;
          moneda?: string;
          medio_pago?: string | null;
          notas?: string | null;
          tarjeta_terminacion?: string | null;
          cuenta_bancaria_id?: string | null;
          usuario_captura_id?: string | null;
          valor_ia_extraido?: unknown;
          tipo_combustible?: string | null;
          tua_incluida?: string | number | null;
          es_pago_afac?: boolean | null;
          es_pago_operador_externo?: boolean | null;
          unidad_negocio?: string | null;
        })
      : null;
    // UN GASTO DE LA TIENDA NUNCA ES COSTO DE UN AVIÓN (invariante 153): la
    // BD lo repite con `gasto_tienda_sin_avion_chk`; aquí el mensaje dice
    // qué hacer. `actual` ya se leyó (el PATCH trae avión/vuelo/tramo).
    if (
      actual &&
      esGastoDeTienda(actual) &&
      (dto.vuelo_id != null || dto.aeronave_id != null || dto.escala_id != null)
    ) {
      throw new BadRequestException({
        message: `Este gasto es de ${NOMBRE_TIENDA}: no lleva avión ni vuelo. Si en realidad es de VuelaTour, primero usa «Regresar a VuelaTour».`,
        error: 'GASTO_DE_LA_TIENDA',
      });
    }
    // …NI CAMBIA A UNA CATEGORÍA QUE OTRO LIBRO REPARTE SOLO (0.0.160): el
    // fijo se prorratea entre la flota y la nómina tiene su módulo sin mirar
    // la unidad. Reenviar la categoría que ya tiene no es cambiarla (el
    // diálogo «Verificar / editar» la manda siempre).
    if (
      actual &&
      esGastoDeTienda(actual) &&
      dto.categoria !== undefined &&
      dto.categoria !== actual.categoria &&
      !categoriaPermitidaEnTienda(dto.categoria)
    ) {
      throw new BadRequestException({
        message: `Este gasto es de ${NOMBRE_TIENDA} y esa categoría no se usa ahí. Usa Paquetería, Servicios, Operaciones u Otro; si en realidad es de VuelaTour, primero usa «Regresar a VuelaTour».`,
        error: 'CATEGORIA_NO_ES_DE_TIENDA',
      });
    }
    // «Pago de AFAC» (invariante 90): eco igual ⇒ fuera del DTO; cambio ⇒
    // oficina, Permiso y la migración (403 / 400 / 503) ANTES de escribir.
    // SOLO DIRECCIÓN (invariante 122): Administración no edita nómina ni
    // gastos personales (ni mueve un gasto hacia esas categorías). Se decide
    // con la categoría del PATCH o la de la fila vigente cuando ya se leyó
    // (`necesitaActual`); no se agrega una lectura solo para esto.
    // Sí con el acceso por persona que da Dirección para ESA categoría
    // (132, nómina; 133, gastos personales).
    await this.vetarCategoriaSoloDireccion(
      rol,
      userId,
      dto.categoria ?? actual?.categoria,
    );
    await this.validarPagoAfacPatch(dto, rol, actual);
    // «Pago al operador externo» (invariante 110): eco igual ⇒ fuera del
    // DTO; cambio ⇒ oficina y, al marcar, vuelo externo + categoría (403 /
    // 400) ANTES de escribir.
    await this.validarPagoOperadorPatch(dto, rol, actual);
    // Un PATCH que SOLO traía marcas (AFAC / pago al operador), iguales a
    // las vigentes: nada que escribir.
    const soloMarcasIguales =
      camposNegocio.length > 0 &&
      camposNegocio.every(
        (k) =>
          (k === 'es_pago_afac' || k === 'es_pago_operador_externo') &&
          (dto as unknown as Record<string, unknown>)[k] === undefined,
      );
    if (soloMarcasIguales && !lineaSello && Object.keys(sello).length === 0) {
      return this.findById(id);
    }
    // REGLA B (28-ago): el TRAMO manda sobre vuelo y avión del gasto.
    // Quitar el vuelo (null) sin decir nada del tramo también quita el
    // tramo: una escala no vive sin su vuelo. Un tramo (nuevo o ya ligado)
    // sella el vuelo si faltaba y se rechaza si es de OTRO vuelo. La
    // herencia del AVIÓN del tramo se aplica más abajo, pasados los candados
    // (que así ven el vuelo efectivo). El DTO tipa string, pero el panel
    // manda null para "quitar" (IsOptional lo deja pasar): vista con null.
    const dtoNull = dto as {
      vuelo_id?: string | null;
      escala_id?: string | null;
    };
    if (
      dtoNull.vuelo_id === null &&
      dtoNull.escala_id === undefined &&
      actual?.escala_id
    ) {
      dtoNull.escala_id = null;
    }
    const escalaEf: string | null | undefined =
      dtoNull.escala_id !== undefined
        ? dtoNull.escala_id
        : (actual?.escala_id ?? null);
    let tramoRef: TramoGastoRef | null = null;
    // Religar el gasto a OTRO vuelo sin decir nada del tramo (flujo "Asignar
    // vuelo" del panel / sugerencias IA: mandan solo vuelo_id) cuando el
    // gasto traía un tramo del vuelo ANTERIOR: el tramo viejo se LIMPIA solo
    // (una escala no vive fuera de su vuelo) y el avión se re-hereda del
    // vuelo nuevo — antes respondía 400 y la oficina no podía corregir el
    // vuelo desde la bandeja. El 400 se conserva solo cuando el DTO manda
    // EXPLÍCITAMENTE una escala que no es del vuelo efectivo.
    let escalaAutoLimpiada = false;
    if (
      actual &&
      escalaEf &&
      (dto.escala_id !== undefined ||
        dto.vuelo_id !== undefined ||
        dto.aeronave_id !== undefined)
    ) {
      tramoRef = await this.resolverTramoGasto(escalaEf);
      const vueloEf =
        dto.vuelo_id !== undefined ? dto.vuelo_id : (actual.vuelo_id ?? null);
      if (vueloEf && vueloEf !== tramoRef.vuelo_id) {
        if (dto.escala_id !== undefined) {
          throw new BadRequestException(
            `El tramo ${tramoRef.tramo} no pertenece al vuelo del gasto: corrige el vuelo o quita la escala.`,
          );
        }
        dtoNull.escala_id = null;
        tramoRef = null;
        escalaAutoLimpiada = true;
      } else if (!vueloEf) {
        dto.vuelo_id = tramoRef.vuelo_id;
      }
    }
    // CONCILIADO CON EL BANCO (14-sep-2026): con pagos parciales el gasto
    // puede tener VARIOS cargos ligados sin estar `conciliado`. Tocar
    // monto/moneda/medio con cargos vivos descuadraría la conciliación (la
    // suma dejaría de cuadrar con el ticket): se exige desvincular primero.
    // Los demás campos (notas, vuelo, categoría, foto…) siguen editables.
    //
    // SOLO CUANDO EL VALOR CAMBIA DE VERDAD (revisión 14-sep-2026): el
    // diálogo «Verificar» del panel manda SIEMPRE monto/moneda/medio (son
    // campos del formulario, se toquen o no). Con la comparación por
    // `!== undefined` a secas, corregir la CATEGORÍA, ligar el VUELO o
    // anotar una nota de un gasto con cargos ligados rebotaba 409 — justo
    // lo que la regla promete que sigue libre.
    if (this.cambiaDineroDelGasto(dto, actual)) {
      const cargos = await this.cargosBancariosDe(id);
      if (cargos > 0) {
        throw new ConflictException({
          message: this.mensajeCargosLigados(cargos, 'corregirlo'),
          error: 'GASTO_CONCILIADO',
          details: { movimientos_ligados: cargos },
        });
      }
    }
    // Gasto con REPARTO MANUAL (gasto_reparto): mutar monto/categoría/vuelo/
    // moneda reubicaría dinero ya atribuido a aviones en silencio — se exige
    // quitar o corregir el reparto primero (pantalla Otros gastos). (Las dos
    // del pago al vendedor no aplican: llevan vuelo y no son repartibles.)
    if (
      dto.monto !== undefined ||
      dto.categoria !== undefined ||
      dto.vuelo_id !== undefined ||
      dto.moneda !== undefined ||
      dto.aeronave_id !== undefined
    ) {
      const repartosDe = await fetchRepartos(this.supabase.service, [id]);
      const filas = repartosDe.get(id);
      if (filas && filas.length > 0) {
        const suma = Math.round(
          filas.reduce((acc, r) => acc + r.monto, 0) * 100,
        );
        if (
          dto.monto !== undefined &&
          Math.round(Number(dto.monto) * 100) < suma
        ) {
          throw new BadRequestException(
            `El gasto está repartido entre aviones por $${(suma / 100).toFixed(2)}: baja o quita el reparto en Otros gastos antes de reducir el monto.`,
          );
        }
        if (
          dto.categoria !== undefined &&
          !CATEGORIAS_REPARTIBLES.has(dto.categoria)
        ) {
          throw new BadRequestException(
            'El gasto está repartido entre aviones: quita el reparto en Otros gastos antes de cambiarlo a esa categoría.',
          );
        }
        if (dto.vuelo_id) {
          throw new BadRequestException(
            'El gasto está repartido entre aviones: quita el reparto en Otros gastos antes de ligarlo a un vuelo.',
          );
        }
        if (dto.moneda !== undefined && dto.moneda !== actual?.moneda) {
          throw new BadRequestException(
            'El gasto está repartido entre aviones (montos en su moneda): quita el reparto antes de cambiar la moneda.',
          );
        }
        if (dto.aeronave_id) {
          throw new BadRequestException(
            'El gasto está repartido entre aviones: el avión individual no aplica — edita el reparto en Otros gastos.',
          );
        }
      }
    }
    // Candado espejo de create(): PERSONAL_DUENO (gasto personal del dueño)
    // jamás lleva vuelo ni avión — se valida el estado EFECTIVO tras el
    // merge (cambiar la categoría hacia PERSONAL con vuelo/avión vivos, o
    // ligar vuelo/avión a un PERSONAL existente, ambos contaminarían
    // balances de la empresa).
    if (
      dto.categoria !== undefined ||
      dto.vuelo_id !== undefined ||
      dto.aeronave_id !== undefined ||
      dto.escala_id !== undefined
    ) {
      const catEf = dto.categoria ?? actual?.categoria;
      const vueloEf =
        dto.vuelo_id !== undefined ? dto.vuelo_id : actual?.vuelo_id;
      const avionEf =
        dto.aeronave_id !== undefined ? dto.aeronave_id : actual?.aeronave_id;
      const escalaEf =
        dto.escala_id !== undefined ? dto.escala_id : actual?.escala_id;
      if (catEf === 'PERSONAL_DUENO' && (vueloEf || avionEf || escalaEf)) {
        throw new BadRequestException(
          'Un gasto personal del dueño no lleva vuelo, avión ni escala: quítalos o usa otra categoría.',
        );
      }
      if (catEf === 'GASOLINA' && (vueloEf || avionEf || escalaEf)) {
        throw new BadRequestException(
          'La gasolina de vehículos no lleva vuelo, avión ni escala (para combustible de aviación usa GAS): quítalos o usa otra categoría.',
        );
      }
      if (catEf === 'VISITA' && (vueloEf || avionEf || escalaEf)) {
        throw new BadRequestException(
          'Un gasto de visita no lleva vuelo, avión ni escala: quítalos o usa otra categoría.',
        );
      }
      // COMISIÓN DEL VENDEDOR (28-sep-2026, invariante 31; las DOS
      // categorías desde el 13-oct-2026, invariante 61): espejo del create()
      // para TODOS los roles, sobre el estado FUSIONADO — desligar el vuelo
      // de una comisión o reclasificar a comisión un gasto sin vuelo ⇒ el
      // mismo 400. Moverla a OTRO vuelo o reclasificarla entre «(VuelaTour)»
      // y «(avión)» con vuelo sigue permitido.
      if (categoriaExigeVueloSiempre(catEf) && !vueloEf && !escalaEf) {
        throw this.errorGastoRequiereVuelo(catEf);
      }
    }
    // El invariante propina <= monto también vive aquí (el create no basta:
    // un PATCH parcial de solo uno de los dos podría dejar ticket negativo).
    if (dto.propina !== undefined || dto.monto !== undefined) {
      const monto = dto.monto ?? Number(actual?.monto);
      const propina = dto.propina ?? Number(actual?.propina ?? 0);
      if (Number(propina) > Number(monto)) {
        throw new BadRequestException(
          'La propina no puede ser mayor que el monto total pagado.',
        );
      }
    }
    // «TUA incluida en este gasto» sobre el estado FUSIONADO (13-oct-2026,
    // invariante 66; regla pura `decidirTuaIncluidaEnUpdate`). Con la llave:
    // las reglas del alta. Sin ella y con una TUA vigente: se LIMPIA (null +
    // warn; la bitácora registra el cambio) si la categoría ya no la admite,
    // si cambió la moneda del gasto o si un rol de campo bajó el monto bajo
    // ella; la oficina que baja el monto sin tocarla recibe 400. Un PATCH
    // que no toca nada de eso no carga `actual` y no decide nada. NO es
    // dinero del banco: no entra a `cambiaDineroDelGasto`, al candado del
    // reparto manual ni al auto-cruce.
    if (conTua && actual) {
      const d = decidirTuaIncluidaEnUpdate({
        enviado: dto.tua_incluida,
        vigente: tuaIncluidaDe(actual),
        categoria: dto.categoria ?? actual.categoria,
        monto: dto.monto ?? Number(actual.monto),
        propina: dto.propina ?? Number(actual.propina ?? 0),
        moneda: dto.moneda ?? actual.moneda,
        monedaCambio: dto.moneda !== undefined && dto.moneda !== actual.moneda,
        esCampo,
      });
      if (d.accion === 'ERROR') throw new BadRequestException(d.error);
      if (d.accion === 'LIMPIAR') {
        dto.tua_incluida = null;
        this.logger.warn(
          `Gasto ${id}: TUA incluida de oficina retirada (${
            d.motivo === 'CATEGORIA'
              ? 'la categoría ya no la admite'
              : d.motivo === 'MONEDA'
                ? 'cambió la moneda del gasto'
                : 'el monto del ticket quedó por debajo'
          }; rol ${rol ?? 'oficina'}); la bitácora registra el cambio.`,
        );
      }
    }
    // Mismo candado del create: corregir el folio hacia uno ya capturado
    // también es duplicar el pago (se excluye el propio gasto).
    if (dto.folio_ticket !== undefined) {
      await this.assertFolioTicketLibre(dto.folio_ticket, id);
    }
    // INDIRECTO jamás se liga a un vuelo (regla 18-ago: no es costo de un
    // vuelo; va a la hoja de indirectos). Se valida el estado FUSIONADO:
    // reclasificar a INDIRECTO un gasto con vuelo, o ligar vuelo a un
    // INDIRECTO, se rechaza con instrucción clara.
    if (dto.categoria !== undefined || dto.vuelo_id !== undefined) {
      const categoriaEfectiva = dto.categoria ?? actual?.categoria;
      const vueloEfectivo =
        dto.vuelo_id !== undefined ? dto.vuelo_id : actual?.vuelo_id;
      if (categoriaEfectiva === 'INDIRECTO' && vueloEfectivo) {
        throw new BadRequestException(
          'Un gasto INDIRECTO no se liga a un vuelo: quítale el vuelo primero (o usa otra categoría).',
        );
      }
      // NOMINA (29-ago): espejo de INDIRECTO — sin vuelo (avión opcional).
      if (categoriaEfectiva === 'NOMINA' && vueloEfectivo) {
        throw new BadRequestException(
          'Un gasto de NÓMINA no se liga a un vuelo: quítale el vuelo primero (o usa otra categoría).',
        );
      }
      // SERVICIOS (29-ago): gasto del AVIÓN sin vuelo (avión permitido).
      if (categoriaEfectiva === 'SERVICIOS' && vueloEfectivo) {
        throw new BadRequestException(
          'Un gasto de SERVICIOS no se liga a un vuelo (es del avión): quítale el vuelo primero (o usa otra categoría).',
        );
      }
    }

    // El combustible se controla POR AVIÓN: quitarle el avión (o cambiar a
    // GAS un gasto sin avión) lo dejaría fuera del balance y del reparto.
    if (dto.categoria !== undefined || dto.aeronave_id !== undefined) {
      const categoriaEf = dto.categoria ?? actual?.categoria;
      const aeronaveEf =
        dto.aeronave_id !== undefined ? dto.aeronave_id : actual?.aeronave_id;
      const vueloEf =
        dto.vuelo_id !== undefined ? dto.vuelo_id : actual?.vuelo_id;
      if (categoriaEf === 'GAS' && !aeronaveEf && !vueloEf) {
        throw new BadRequestException(
          'La carga de combustible necesita el avión: asigna la aeronave antes de quitarla.',
        );
      }
    }
    // Herencia tramo/vuelo→avión también por PATCH (el flujo "Asignar
    // vuelo" del panel no sellaba el avión y la carga seguía invisible para
    // el reparto). Misma prioridad que create()/`avionDelGasto`:
    //  - con TRAMO: el avión del tramo (`escala.aeronave_id ??
    //    vuelo.aeronave_id`) se sella al cambiar de tramo, al ligar vuelo o
    //    si el gasto no tenía avión — un avión explícito del usuario se
    //    respeta (con aviso ⚠ abajo si difiere del tramo);
    //  - solo VUELO: el avión del vuelo cuando el gasto no tenía avión.
    let aeronaveHeredada: string | null = null;
    if (actual && dto.aeronave_id === undefined) {
      if (
        tramoRef?.aeronave_id &&
        (dto.escala_id !== undefined || dto.vuelo_id || !actual.aeronave_id)
      ) {
        aeronaveHeredada = tramoRef.aeronave_id;
      } else if (
        !tramoRef &&
        dto.vuelo_id &&
        // Tramo auto-limpiado: el avión sellado venía del tramo VIEJO — se
        // re-hereda del vuelo nuevo aunque el gasto ya tuviera avión.
        (escalaAutoLimpiada || !actual.aeronave_id)
      ) {
        const { data: vueloRef } = await this.supabase.service
          .from('vuelo')
          .select('aeronave_id')
          .eq('id', dto.vuelo_id)
          .maybeSingle();
        aeronaveHeredada = (vueloRef?.aeronave_id as string | null) ?? null;
      }
    }
    // Aviso contra el avión EFECTIVO tras el merge (explícito del DTO →
    // heredado → el que ya tenía el gasto): así el aviso siempre es
    // verdadero — los lectores cuentan el gasto al avión del tramo
    // (`avionDelGasto`) y esto lo dice cuando difiere.
    const avionEfectivo =
      dto.aeronave_id !== undefined
        ? (dto.aeronave_id ?? undefined)
        : (aeronaveHeredada ?? actual?.aeronave_id ?? undefined);
    const avisoTramo = await this.avisoAvionDistintoAlTramo(
      avionEfectivo,
      tramoRef,
    );

    // «No obtenida» con motivo (invariante 115): obligatorio al marcarla,
    // se limpia al salir; sin la migración, 400 (la columna no se nombra).
    await this.prepararNotaFacturacion(
      dto,
      dto as Record<string, unknown>,
      actual ?? null,
      id,
    );
    // Campos del DTO que NO son columna de gasto: reventarían el UPDATE.
    const cols: Record<string, unknown> = { ...dto };
    // Por pagar (invariante 93): SOLO si cambia (con la migración).
    if (porPagarEscribir !== undefined) cols.por_pagar = porPagarEscribir;
    // Mismo TC de 6 decimales que en el alta (tc.util): corregir el tipo de
    // cambio por PATCH no puede dejar un número distinto al que convierte.
    if (cols.tc_gasto !== undefined)
      cols.tc_gasto = normalizarTc(cols.tc_gasto);
    delete cols.capturar_como_piloto;
    delete cols.leer_con_ia;
    delete cols.permitir_fecha_antigua;
    // La llave de idempotencia se fija SOLO al crear y se CONSERVA: un PATCH
    // jamás la reescribe (colisionaría con otra captura o le robaría su
    // llave) ni la borra; mandarla en el PATCH es inocuo (10-sep-2026).
    delete cols.client_request_id;
    // El momento de captura también se fija UNA sola vez (7-sep): un PATCH
    // (edición, reintento del outbox) jamás lo reescribe. En el PATCH el
    // valor es el sello de la CORRECCIÓN (ya consumido arriba).
    delete cols.capturado_en;
    // Acoplamiento medio↔tarjeta (3-sep): el CHECK gasto_check exige
    // terminación null salvo TARJETA_CORP. Cambiar a otro medio LIMPIA la
    // tarjeta (antes: 500 y oficina no podía corregir un medio mal
    // capturado); cambiar a TARJETA_CORP sin terminación la sella con la
    // misma regla que el alta (voucher IA → tarjeta asignada al capturador).
    if (cols.tarjeta_terminacion === '') cols.tarjeta_terminacion = null;
    const acople = acoplarTarjetaEnUpdate(
      {
        medio_pago: dto.medio_pago,
        tarjeta_terminacion: cols.tarjeta_terminacion as
          | string
          | null
          | undefined,
      },
      actual,
    );
    if (acople === 'limpiar') {
      cols.tarjeta_terminacion = null;
    } else if (acople === 'sellar') {
      cols.tarjeta_terminacion = await this.sellarTarjetaTerminacion({
        medioPago: MedioPago.TARJETA_CORP,
        explicita: null,
        valorIa: dto.valor_ia_extraido ?? actual?.valor_ia_extraido,
        capturaId: actual?.usuario_captura_id ?? null,
      });
    }
    // Cuenta de donde salió el pago (invariante 98): cambiar a un medio que
    // no la lleva la LIMPIA; una cuenta nueva se valida (existe y activa).
    {
      const cuenta = cuentaParaGuardar(
        dto.medio_pago ?? actual?.medio_pago ?? null,
        dto.cuenta_bancaria_id,
        actual?.cuenta_bancaria_id ?? null,
      );
      if (cuenta === undefined) {
        delete cols.cuenta_bancaria_id;
      } else {
        if (cuenta && cuenta !== (actual?.cuenta_bancaria_id ?? null)) {
          await this.validarCuentaBancaria(cuenta);
        }
        if (cuenta === (actual?.cuenta_bancaria_id ?? null)) {
          delete cols.cuenta_bancaria_id;
        } else {
          cols.cuenta_bancaria_id = cuenta;
        }
      }
    }
    if (aeronaveHeredada) cols.aeronave_id = aeronaveHeredada;
    else if (escalaAutoLimpiada && dto.aeronave_id === undefined) {
      // El vuelo nuevo no tiene avión (externo sin referencia): el avión
      // sellado por el tramo viejo ya no aplica (libro EXTERNOS).
      cols.aeronave_id = null;
    }
    // Aviso ⚠ avión ≠ tramo: UNA sola vez y sin apilar — se retira cualquier
    // aviso anterior del mismo tipo (otro avión, otro tramo, tramo ya
    // limpiado) antes de poner el vigente; repetir el PATCH no cambia nada.
    // También al QUITAR el tramo (escala_id: null) o DESLIGAR el vuelo
    // (vuelo_id: null → el tramo se limpia arriba): sin tramo el aviso es
    // falso y se quedaba pegado (verificación 28-ago).
    const tramoQuitado =
      dtoNull.escala_id === null || dtoNull.vuelo_id === null;
    if (avisoTramo || tramoRef !== null || escalaAutoLimpiada || tramoQuitado) {
      const notasBase =
        dto.notas !== undefined ? dto.notas : (actual?.notas ?? null);
      const sinAvisoViejo = quitarAvisoAvionTramo(notasBase);
      const notasNuevas = avisoTramo
        ? sinAvisoViejo
          ? `${sinAvisoViejo}\n${avisoTramo}`
          : avisoTramo
        : sinAvisoViejo;
      if ((notasNuevas ?? null) !== (notasBase ?? null)) {
        cols.notas = notasNuevas;
      }
    }
    if (dto.folio_ticket !== undefined) {
      cols.folio_ticket = dto.folio_ticket?.trim() || null;
    }
    // COMBUSTIBLE DEL AVIÓN (invariante 43): con un PATCH que trae
    // `tipo_combustible` o mueve el gasto GAS de avión/vuelo/tramo (o lo
    // vuelve GAS), la regla se re-aplica contra el avión VIGENTE tras el
    // merge. La oficina tampoco deja un tipo distinto al del avión: si el
    // avión de verdad cambió de combustible, se corrige en su ficha.
    await this.ajustarCombustibleEnUpdate(dto, actual, cols, {
      tramoRef,
      escalaVigente:
        dtoNull.escala_id !== undefined
          ? dtoNull.escala_id
          : (actual?.escala_id ?? null),
      vueloVigente:
        dto.vuelo_id !== undefined
          ? (dtoNull.vuelo_id ?? null)
          : (actual?.vuelo_id ?? null),
    });
    // Bitácora de la corrección tardía (B3): se anexa a las notas VIGENTES
    // (las del PATCH, o las que ya tenía el gasto) y el trigger
    // tg_gasto_bitacora la registra como diff de `notas`.
    if (lineaSello) {
      const notasBase =
        cols.notas !== undefined
          ? (cols.notas as string | null)
          : dto.notas !== undefined
            ? dto.notas
            : (actual?.notas ?? null);
      cols.notas = anexarSello(notasBase, lineaSello);
    }
    // CIERRE DE MES (16-oct-2026, invariante 89): si el PATCH cambia algo
    // que mueve dinero o de mes (monto, moneda, T.C., fecha, vuelo, tramo,
    // avión, categoría, medio, propina, TUA, litros), el estado de ANTES y
    // el de DESPUÉS deben caer en meses abiertos (409 MES_CERRADO). Solo
    // clasificación (proveedor, notas, facturación, visto bueno) no se
    // bloquea, y tampoco «marcar pagado» SIN cambio de fecha (invariante 93,
    // acuerdo del 19-oct-2026: `tocaCandadoMesCerrado`).
    if (tocaCandadoMesCerrado(cols)) {
      await this.candadoMesCerradoGasto(id, cols);
    }
    // CAS (B1): con `if_updated_at` el UPDATE solo aplica si updated_at sigue
    // siendo el que leyó el cliente (ventana ±1 ms); 0 filas ⇒ releer y 409
    // CONFLICTO_VERSION con la fila viva (gana el servidor).
    const { data, error } = await aplicarCas(
      this.supabase.service
        .from('gasto')
        .update({ ...cols, ...sello, updated_by: userId })
        .eq('id', id),
      ifUpdatedAt,
    )
      .select(await this.cols())
      .maybeSingle();
    if (error) {
      if (error.code === '23503')
        throw new BadRequestException(
          `Referenced entity not found: ${error.message}`,
        );
      // NO_FACTURABLE / NO_OBTENIDA sin su migración (ver create): 400.
      const sinMigracion = mensajeEstatusSinMigracion(
        error,
        dto.estatus_facturacion,
      );
      if (sinMigracion) throw new BadRequestException(sinMigracion);
      this.lanzarErrorComisionVendedor(
        error,
        dto.categoria ?? actual?.categoria,
      );
      // CHECK de BD (medio↔tarjeta, propina, monto): 409 legible, nunca 500.
      if (error.code === '23514')
        throw new ConflictException(mensajeCheckGasto(error));
      if (error.code === '23505')
        throw new ConflictException(
          `Ya existe un gasto con el folio/remisión "${dto.folio_ticket}": es el mismo pago capturado dos veces. Si de verdad es otro ticket, corrige el folio.`,
        );
      throw new Error(error.message);
    }
    if (!data) {
      if (!ifUpdatedAt) throw new NotFoundException(`Gasto ${id} not found`);
      // findById lanza 404 si ya no existe; si existe, la versión difiere.
      const vivo = (await this.findById(id)) as Record<string, unknown>;
      throw conflictoVersion({
        entidad: 'gasto',
        actual: vivo,
        enviado: ifUpdatedAt,
      });
    }
    // AUTO-CRUCE con el banco: solo cuando cambió algo que decide el cruce
    // (monto, moneda, fecha o medio) o se MARCÓ PAGADO (invariante 93,
    // revisión P14a: hasta entonces no era cruzable; un vencido que conserva
    // su fecha también). Editar notas o el vuelo no dispara nada.
    // Best-effort: jamás afecta la respuesta del PATCH. La fecha del pago
    // desde Conciliación (invariante 74) lo APAGA: ahí liga la persona con
    // «Vincular» (con montos repetidos el cruce podía ligar OTRO cargo sin
    // que el panel se enterara). Un por pagar vigente no cruza
    // (`cruzarConBancoBestEffort`).
    if (
      opciones.autoCruce !== false &&
      (dto.monto !== undefined ||
        dto.moneda !== undefined ||
        dto.fecha_gasto !== undefined ||
        dto.medio_pago !== undefined ||
        porPagarEscribir === false)
    ) {
      this.cruzarConBancoBestEffort(data, userId);
    }
    // Invariante 93: `estado_pago` con la migración.
    return conEstadoPago(data, hoyCancun());
  }

  /**
   * CIERRE DE MES (16-oct-2026, invariante 89): candado de UN gasto vivo —
   * su estado de ANTES (leído) y, con `cambios`, el de DESPUÉS (fusionado)
   * deben contar en meses abiertos. Sin la migración no lee nada.
   */
  private async candadoMesCerradoGasto(
    id: string,
    cambios: Record<string, unknown>,
  ): Promise<void> {
    const sb = this.supabase.service;
    if (!(await cierreMesDisponible(sb))) return;
    const { data, error } = await sb
      .from('gasto')
      .select(
        'id, categoria, fecha_gasto, monto, vuelo_id, aeronave_id, escala_id',
      )
      .eq('id', id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return;
    const antes = data as GastoParaCandado;
    const despues: GastoParaCandado = { ...antes };
    for (const k of [
      'categoria',
      'fecha_gasto',
      'monto',
      'vuelo_id',
      'aeronave_id',
      'escala_id',
    ] as const) {
      if (k in cambios) {
        (despues as Record<string, unknown>)[k] = cambios[k] ?? null;
      }
    }
    await assertGastoEnMesAbierto(sb, [antes, despues]);
  }

  /** ¿Ya existe un gasto con esa llave de idempotencia? (replay). */
  private async gastoConLlaveExiste(llave: string): Promise<boolean> {
    const { data, error } = await this.supabase.service
      .from('gasto')
      .select('id')
      .eq('client_request_id', llave)
      .maybeSingle();
    if (error) return false;
    return data != null;
  }

  /**
   * FECHA DEL PAGO DESDE CONCILIACIÓN (14-oct-2026, API 0.0.76, invariante
   * 74): `PATCH /v1/expenses/:id/fecha`, solo ADMIN y FACTURACION. Cambia
   * SOLO `fecha_gasto` (y `fecha_hora_carga` a la misma hora Cancún del día
   * nuevo, si la tiene) de un gasto BANCARIO. La decisión y los textos son
   * PUROS (`cambio-fecha-gasto.util`); aquí solo se lee y se escribe:
   *  1. las dos fechas, ANTES de tocar la BD (400);
   *  2. el gasto con `GASTO_CAMBIO_FECHA_COLS` (404 GASTO_NO_EXISTE);
   *  3. sus repartos (solo categorías repartibles) y, si cambia el mes, las
   *     matrículas de los textos (best-effort: si fallan, «del avión»);
   *  4. la decisión (409 con `code` y `details` —también
   *     FECHA_GASTO_YA_CONCILIADO si quien concilia lo ligó mientras tanto—,
   *     o 200 sin escribir si ya tenía esa fecha: doble clic idempotente);
   *  5. la escritura por `update()` con CAS sobre el `updated_at` LEÍDO
   *     (409 CONFLICTO_VERSION si algo cambió entre la lectura y el UPDATE)
   *     y SIN auto-cruce: liga la persona con «Vincular».
   * No toca verificado_*, el medio, el monto ni los cargos ligados; la
   * bitácora (`tg_gasto_bitacora`) registra el antes/después con actor =
   * `updated_by` (quien concilia).
   */
  async cambiarFechaGasto(
    id: string,
    dto: CambioFechaGastoDto,
    userId: string,
    rol?: Rol,
  ): Promise<CambioFechaGastoRespuesta> {
    // UN solo «hoy» para toda la petición (validación, meses terminados).
    const hoy = hoyCancun();
    const errFechas = errorDeFechasCambio(
      dto.fecha_gasto,
      dto.fecha_anterior,
      hoy,
    );
    if (errFechas) throw excepcionCambioFecha(errFechas);
    const { data, error } = await this.supabase.service
      .from('gasto')
      // CIERRE DE MES (invariante 89): con la migración, el embed del vuelo
      // trae su mes contable (el 409 FUERA_DEL_MES_DEL_VUELO acepta el real
      // y el contable de un vuelo diferido).
      .select(
        gastoCambioFechaCols(
          await cierreMesDisponible(this.supabase.service),
          // Invariante 90: el texto del reparto que mueve la fecha sabe si
          // el gasto es un pago de AFAC (no mueve ningún reparto).
          await afacRealDisponible(this.supabase.service),
        ) as typeof GASTO_CAMBIO_FECHA_COLS,
      )
      .eq('id', id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) {
      throw new NotFoundException({
        message: 'Ese gasto ya no existe: recarga la página.',
        error: 'GASTO_NO_EXISTE',
      });
    }
    const gasto = data as unknown as GastoCambioFecha;
    const repartos = CATEGORIAS_REPARTIBLES.has(gasto.categoria ?? '')
      ? ((await fetchRepartos(this.supabase.service, [id])).get(id) ?? []).map(
          (r) => ({ aeronave_id: r.aeronave_id, monto: r.monto }),
        )
      : [];
    const actual = String(gasto.fecha_gasto).slice(0, 10);
    const cambiaDeMes = actual.slice(0, 7) !== dto.fecha_gasto.slice(0, 7);
    const matriculas = cambiaDeMes
      ? await this.matriculasDe(
          avionesParaTextos(gasto, dto.fecha_gasto, repartos),
        )
      : new Map<string, string>();
    const d = decidirCambioFechaGasto({
      gasto,
      nueva: dto.fecha_gasto,
      anterior: dto.fecha_anterior,
      hoy,
      confirmar: dto.confirmar === true,
      repartos,
      matricula: (a) => matriculas.get(a) ?? null,
    });
    if (d.tipo === 'ERROR' || d.tipo === 'CONFIRMAR') {
      throw excepcionCambioFecha(d.error);
    }
    if (d.tipo === 'SIN_CAMBIO') {
      return {
        id,
        fecha_gasto: actual,
        fecha_anterior: actual,
        cambio: false,
        cambia_de_mes: false,
        fecha_hora_carga: gasto.fecha_hora_carga ?? null,
        fecha_hora_carga_movida: false,
        updated_at: gasto.updated_at,
        aviso: null,
      };
    }
    const cambio: UpdateGastoDto = {
      fecha_gasto: dto.fecha_gasto,
      ...(d.fecha_hora_carga ? { fecha_hora_carga: d.fecha_hora_carga } : {}),
      if_updated_at: gasto.updated_at,
      // La banda de ESTA ruta (arriba, con el «hoy» de la petición) es la de
      // oficina de `assertFechaRazonable` con el MISMO borde (365 días atrás
      // pasa, 366 no; misma cuenta a mediodía UTC) y más estricta hacia
      // adelante (nunca después de hoy). `update()` la volvería a evaluar
      // con OTRO reloj: si la medianoche de Cancún cae entre la lectura y la
      // escritura, una fecha de justo 365 días que la ruta ya aceptó saldría
      // 400 con el texto del PATCH general («marca permitir fecha antigua»,
      // que en Conciliación no existe). La bandera solo evita esa segunda
      // evaluación; `update()` la quita antes del UPDATE (no es columna).
      permitir_fecha_antigua: true,
    };
    const fila = (await this.update(id, cambio, userId, rol, {
      autoCruce: false,
    })) as unknown as {
      fecha_gasto: string;
      fecha_hora_carga: string | null;
      updated_at: string;
    };
    this.logger.log(
      `Fecha del gasto ${id} desde Conciliación: ${actual} → ${dto.fecha_gasto}${
        d.fecha_hora_carga ? ` (carga ${d.fecha_hora_carga})` : ''
      } por ${userId}`,
    );
    return {
      id,
      fecha_gasto: String(fila.fecha_gasto).slice(0, 10),
      fecha_anterior: actual,
      cambio: true,
      cambia_de_mes: d.cambia_de_mes,
      fecha_hora_carga: fila.fecha_hora_carga ?? null,
      // Solo si ESTA llamada la movió (la de la fila puede ya caer en el
      // día nuevo y no tocarse): el panel no afirma un cambio que no hubo.
      fecha_hora_carga_movida: d.fecha_hora_carga != null,
      updated_at: fila.updated_at,
      aviso: d.aviso,
    };
  }

  /**
   * Matrículas de los aviones que nombran los TEXTOS de la confirmación de
   * la fecha del pago (invariante 74). Cosméticas: si la lectura falla, warn
   * y un Map vacío (los textos dicen «del avión»). Nunca lanza.
   */
  private async matriculasDe(
    ids: readonly string[],
  ): Promise<Map<string, string>> {
    const unicos = [...new Set(ids.filter((x) => !!x))];
    const out = new Map<string, string>();
    if (unicos.length === 0) return out;
    try {
      const { data, error } = await this.supabase.service
        .from('aeronave')
        .select('id, matricula')
        .in('id', unicos);
      if (error) {
        this.logger.warn(`Cambio de fecha sin matrículas: ${error.message}`);
        return out;
      }
      for (const a of (data ?? []) as Array<{
        id: string;
        matricula: string | null;
      }>) {
        if (a.matricula) out.set(a.id, a.matricula);
      }
      return out;
    } catch (err) {
      this.logger.warn(
        `Cambio de fecha sin matrículas: ${err instanceof Error ? err.message : String(err)}`,
      );
      return new Map<string, string>();
    }
  }

  /**
   * Re-aplica la regla del combustible en un PATCH de un gasto GAS
   * (invariante 43, fuente única PURA `ajustarCombustiblePatch`). Escribe en
   * `cols` (el UPDATE que se va a mandar): `tipo_combustible` cuando cambia,
   * las notas (la corrección de OTRO avión se retira; la nueva se agrega SIN
   * duplicarla; el renglón «Combustible AVGAS|TURBOSINA …» de la app queda
   * con el tipo final) y `requiere_visto_bueno = true` solo con una corrección
   * NUEVA. Sin la columna (migración pendiente), sin avión o sin el avión en
   * la BD: no toca nada.
   *
   * El avión es aquel al que CUENTA el gasto tras el merge, con la MISMA
   * prioridad que `avionDelGasto` (balance, reparto, Libro Dinero): el del
   * TRAMO vigente (con herencia del vuelo) → el explícito (o heredado) del
   * gasto → el del vuelo vigente. Así un PATCH que quita el avión de una
   * carga con vuelo también pasa por la regla.
   */
  private async ajustarCombustibleEnUpdate(
    dto: UpdateGastoDto,
    actual: {
      categoria?: string;
      aeronave_id?: string | null;
      notas?: string | null;
      tipo_combustible?: string | null;
    } | null,
    cols: Record<string, unknown>,
    vigente: {
      tramoRef: TramoGastoRef | null;
      escalaVigente: string | null;
      vueloVigente: string | null;
    },
  ): Promise<void> {
    if (!actual) return;
    const toca =
      dto.tipo_combustible !== undefined ||
      dto.aeronave_id !== undefined ||
      dto.vuelo_id !== undefined ||
      dto.escala_id !== undefined ||
      dto.categoria !== undefined;
    const categoria = dto.categoria ?? actual.categoria;
    if (!toca || categoria !== CategoriaGasto.GAS) return;
    if (!(await combustibleAeronaveDisponible(this.supabase.service))) return;
    let avionId: string | null = null;
    if (vigente.escalaVigente) {
      const tramo =
        vigente.tramoRef?.escala_id === vigente.escalaVigente
          ? vigente.tramoRef
          : await this.resolverTramoGasto(vigente.escalaVigente);
      avionId = tramo.aeronave_id;
    }
    avionId ??=
      cols.aeronave_id !== undefined
        ? (cols.aeronave_id as string | null)
        : (actual.aeronave_id ?? null);
    if (!avionId && vigente.vueloVigente) {
      const { data: vueloRef } = await this.supabase.service
        .from('vuelo')
        .select('aeronave_id')
        .eq('id', vigente.vueloVigente)
        .maybeSingle();
      avionId = (vueloRef?.aeronave_id as string | null) ?? null;
    }
    if (!avionId) return;
    const { data: avion } = await this.supabase.service
      .from('aeronave')
      .select('id, matricula, combustible')
      .eq('id', avionId)
      .maybeSingle();
    if (!avion) return;
    const notasBase =
      cols.notas !== undefined
        ? (cols.notas as string | null)
        : (actual.notas ?? null);
    const r = ajustarCombustiblePatch({
      notas: notasBase,
      guardado: actual.tipo_combustible,
      enviado: dto.tipo_combustible,
      delAvion: (avion as { combustible?: unknown }).combustible,
      matricula: (avion as { matricula?: string | null }).matricula ?? null,
    });
    if (!r) return;
    const tipoEfectivo =
      cols.tipo_combustible !== undefined
        ? (cols.tipo_combustible as string | null)
        : (actual.tipo_combustible ?? null);
    if (r.tipo !== tipoEfectivo) cols.tipo_combustible = r.tipo;
    if ((r.notas ?? null) !== (notasBase ?? null)) cols.notas = r.notas;
    if (r.marcarVistoBueno) cols.requiere_visto_bueno = true;
  }

  /**
   * MOVER UN GASTO ENTRE VUELATOUR Y LA TIENDA (10-dic-2026, invariante
   * 153; `PATCH :id/unidad`). Cambia SOLO `unidad_negocio`: monto, fecha,
   * categoría, medio, banco y comprobante se quedan como están (la liga con
   * el cargo del banco no se toca: la cuenta es de VuelaTour en los dos
   * casos). Candados (fuente única `motivoNoEsDeTienda`):
   *  - a TIENDA: sin avión, vuelo ni tramo; no es un cargo de bodega; con
   *    una categoría de la tienda;
   *  - a VUELATOUR: no es el pago de una compra (409 GASTO_DE_COMPRA: se
   *    desliga desde la compra; la BD lo volvería a marcar TIENDA).
   * Repetir la misma unidad responde la fila sin escribir. Un gasto que
   * cuenta en un mes CERRADO no se mueve (409 MES_CERRADO, invariante 89).
   * La bitácora (`tg_gasto_bitacora`) registra el antes/después.
   *
   * `categoria` (0.0.160, opcional, SOLO hacia la tienda): con qué categoría
   * queda el gasto en la tienda, en la MISMA escritura — así «Mover a Air
   * Shop» es un solo paso y la oficina dice qué es: `REFACCION` = mercancía
   * que falta registrar como compra (no resta al resultado de la tienda) u
   * otra categoría de la tienda = gasto propio (sí resta). Al cambiarla, la
   * categoría de ORIGEN no puede ser de las que nunca son de la tienda
   * (`CATEGORIAS_NO_LIGABLES`: combustible, TUAS, nómina, fijos, comisiones,
   * gasto personal…: 409 CATEGORIA_NO_SE_MUEVE). Un gasto que ya es de la
   * tienda se reclasifica igual (salvo el pago de una compra: 409
   * GASTO_DE_COMPRA). Un gasto REPARTIDO entre aviones no se mueve (409
   * GASTO_REPARTIDO): sus partes seguirían cargadas a los aviones.
   */
  async cambiarUnidad(
    id: string,
    unidad: UnidadNegocio,
    userId: string,
    categoria?: string | null,
  ): Promise<Record<string, unknown>> {
    const sb = this.supabase.service;
    const categoriaNueva =
      typeof categoria === 'string' && categoria.trim() !== ''
        ? categoria.trim()
        : null;
    if (categoriaNueva != null) {
      if (unidad !== UNIDAD_TIENDA) {
        throw new BadRequestException({
          message: `La categoría solo se elige al mover el gasto a ${NOMBRE_TIENDA}.`,
          error: 'CATEGORIA_SOLO_HACIA_TIENDA',
        });
      }
      if (!categoriaPermitidaEnTienda(categoriaNueva)) {
        throw new BadRequestException({
          message: `Esa categoría no se usa en ${NOMBRE_TIENDA}. Usa Refacción, Paquetería, Servicios, Operaciones u Otro.`,
          error: 'CATEGORIA_NO_ES_DE_TIENDA',
        });
      }
    }
    const { data: g, error } = await sb
      .from('gasto')
      .select(
        'id, categoria, aeronave_id, vuelo_id, escala_id, inventario_movimiento_id, medio_pago, compra_id, unidad_negocio',
      )
      .eq('id', id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!g) {
      throw new NotFoundException({
        message: MENSAJE_GASTO_NO_EXISTE,
        error: 'GASTO_NO_EXISTE',
      });
    }
    const fila = g as {
      categoria: string | null;
      aeronave_id: string | null;
      vuelo_id: string | null;
      escala_id: string | null;
      inventario_movimiento_id: string | null;
      medio_pago: string | null;
      compra_id: string | null;
      unidad_negocio: string | null;
    };
    const cambiaCategoria =
      categoriaNueva != null && categoriaNueva !== fila.categoria;
    if (fila.unidad_negocio === unidad && !cambiaCategoria) {
      return await this.findById(id);
    }
    if (unidad === UNIDAD_TIENDA) {
      if (cambiaCategoria && fila.compra_id != null) {
        throw new ConflictException({
          message: `Este gasto es el pago de una compra de ${NOMBRE_TIENDA}: su tipo no se cambia aquí.`,
          error: 'GASTO_DE_COMPRA',
          details: { compra_id: fila.compra_id },
        });
      }
      if (
        cambiaCategoria &&
        fila.unidad_negocio !== UNIDAD_TIENDA &&
        CATEGORIAS_NO_LIGABLES.includes(fila.categoria ?? '')
      ) {
        throw new ConflictException({
          message: `Los gastos de esa categoría no se mueven a ${NOMBRE_TIENDA}: son de VuelaTour o de sus aviones.`,
          error: 'CATEGORIA_NO_SE_MUEVE',
          details: { categoria: fila.categoria },
        });
      }
      const motivo = motivoNoEsDeTienda(
        cambiaCategoria ? { ...fila, categoria: categoriaNueva } : fila,
      );
      if (motivo) {
        throw new ConflictException({
          message: motivo.message,
          error: motivo.code,
        });
      }
      // REPARTIDO ENTRE AVIONES (0.0.160): las partes de `gasto_reparto`
      // siguen cargadas a cada avión; un gasto de la tienda no puede ser a
      // la vez costo de la flota.
      if (fila.unidad_negocio !== UNIDAD_TIENDA) {
        const repartos = await fetchRepartos(sb, [id]);
        if ((repartos.get(id) ?? []).length > 0) {
          throw new ConflictException({
            message: `Este gasto está repartido entre aviones: quita el reparto en Otros gastos antes de moverlo a ${NOMBRE_TIENDA}.`,
            error: 'GASTO_REPARTIDO',
          });
        }
      }
    } else if (fila.compra_id != null) {
      throw new ConflictException({
        message: `Este gasto es el pago de una compra de ${NOMBRE_TIENDA}. Para regresarlo a VuelaTour, primero quítalo de la compra.`,
        error: 'GASTO_DE_COMPRA',
        details: { compra_id: fila.compra_id },
      });
    }
    // CIERRE DE MES (invariante 89): mover el gasto lo saca de (o lo mete
    // a) «otros gastos» de VuelaTour en el mes de su fecha: un mes cerrado
    // no se toca (409 MES_CERRADO).
    await this.candadoMesCerradoGasto(id, {});
    const { error: errUpd } = await sb
      .from('gasto')
      .update({
        unidad_negocio: unidad,
        ...(cambiaCategoria ? { categoria: categoriaNueva } : {}),
        updated_by: userId,
      })
      .eq('id', id);
    if (errUpd) throw new Error(errUpd.message);
    return await this.findById(id);
  }

  /**
   * Baja de un gasto. Los 409 llevan `code` (10-sep-2026, B4) para que la
   * app decida sin regex: GASTO_CONCILIADO, GASTO_DE_COMPRA, GASTO_REPARTIDO
   * (el candado GASTO_EN_REPOSICION vive en `assertOwnEnVentana`, que el
   * controller corre antes para los roles de campo). `capturadoEn` = sello
   * de la baja encolada (B3): deja «baja capturada el … · recibida el …» en
   * la bitácora del gasto antes de borrarlo.
   */
  async remove(id: string, userId: string, rol?: Rol, capturadoEn?: string) {
    // 400 si el sello viene mal, antes de tocar nada.
    const lineaSello = lineaSelloCorreccion(
      'Baja',
      resolverSelloCorreccion(capturadoEn),
    );
    // Un gasto conciliado está amarrado a un movimiento bancario (FK con
    // set null): borrarlo dejaría el movimiento "conciliado" apuntando a
    // nada y la conciliación se sobreestimaría en silencio.
    const gasto = await this.findById(id);
    // CIERRE DE MES (16-oct-2026, invariante 89): no se borra un gasto que
    // cuenta en un mes cerrado (409 MES_CERRADO).
    await this.candadoMesCerradoGasto(id, {});
    // Pagos PARCIALES (14-sep-2026): el candado mira los CARGOS ligados, no
    // solo la bandera — un gasto con un pago parcial no está `conciliado`
    // pero ya tiene banco detrás.
    const cargosLigados = await this.cargosBancariosDe(id);
    if (cargosLigados > 0) {
      throw new ConflictException({
        message: this.mensajeCargosLigados(cargosLigados, 'eliminarlo'),
        error: 'GASTO_CONCILIADO',
        details: { movimientos_ligados: cargosLigados },
      });
    }
    if (gasto.conciliado === true) {
      throw new ConflictException({
        message:
          'Este gasto ya está conciliado con el banco; desconcíliaselo en Conciliación antes de eliminarlo.',
        error: 'GASTO_CONCILIADO',
      });
    }
    // PAGO de una compra de refacciones (28-ago): la FK es `set null`, así
    // que borrarlo dejaría la compra sin ese pago EN SILENCIO (su costo
    // prorrateado en bodega ya no cuadraría con nada). Se desliga primero
    // desde Compras, con intención.
    const compraId = (gasto.compra_id as string | null) ?? null;
    if (compraId) {
      const { data: compra } = await this.supabase.service
        .from('compra')
        .select('folio')
        .eq('id', compraId)
        .maybeSingle();
      const folio = (compra as { folio?: number } | null)?.folio;
      throw new ConflictException({
        message: `Este gasto es un pago de la compra #${folio ?? '?'} de refacciones; quítalo primero desde Compras.`,
        error: 'GASTO_DE_COMPRA',
        details: { compra_id: compraId, folio: folio ?? null },
      });
    }
    // Gasto REPARTIDO entre aviones: el reparto es acto de oficina — el
    // piloto/mecánico no puede tirar la atribución de N aviones al borrar su
    // captura (cascade); la oficina sí puede y se le informa en la respuesta.
    const repartosDel = await fetchRepartos(this.supabase.service, [id]);
    const filasReparto = repartosDel.get(id) ?? [];
    if (
      filasReparto.length > 0 &&
      (rol === Rol.PILOTO || rol === Rol.MECANICO || rol === Rol.VISITANTE)
    ) {
      throw new ConflictException({
        message:
          'La oficina ya repartió este gasto entre aviones: pídeles a ellos eliminarlo o corregirlo.',
        error: 'GASTO_REPARTIDO',
        details: { repartos: filasReparto.length },
      });
    }
    // Atribución del borrado en la bitácora (1-sep): el trigger de BD toma
    // OLD.updated_by como actor del DELETE, así que se sella ANTES de borrar.
    // Sin sello de baja el diff de negocio es vacío → el trigger NO inserta
    // fila; con baja tardía (B3) la línea va a `notas` y SÍ queda en la
    // bitácora (UPDATE con la línea + DELETE con el snapshot).
    const { error: selloErr } = await this.supabase.service
      .from('gasto')
      .update({
        updated_by: userId,
        ...(lineaSello
          ? { notas: anexarSello(gasto.notas as string | null, lineaSello) }
          : {}),
      })
      .eq('id', id);
    if (selloErr) throw new Error(selloErr.message);
    const { error } = await this.supabase.service
      .from('gasto')
      .delete()
      .eq('id', id);
    if (error) throw new Error(error.message);
    return {
      deleted: true,
      id,
      reparto_eliminado:
        filasReparto.length > 0 ? filasReparto.length : undefined,
    };
  }

  // ===== Reparto MANUAL de gastos generales entre aviones (26-ago-2026) ====

  /**
   * Gastos GENERALES del periodo (sin vuelo, categorías OTRO/FIJO/
   * INDIRECTO/GASOLINA/VISITA; la NÓMINA salió el 16-oct-2026, invariante 91)
   * con su reparto embebido + resumen del mes: total, asignado a aviones y
   * gasto de la EMPRESA VuelaTour (remanentes + no asignados), por moneda.
   * Alimenta la pantalla "Otros gastos".
   */
  async listOtrosGastos(desdeQ?: string, hastaQ?: string) {
    // Default: mes corriente en hora Cancún (mismo helper que el balance).
    const hoy = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Cancun',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    const [y, m] = hoy.split('-').map(Number);
    const fin = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const desdeSinPiso = desdeQ ?? `${hoy.slice(0, 7)}-01`;
    const hasta =
      hastaQ ?? `${hoy.slice(0, 7)}-${String(fin).padStart(2, '0')}`;
    if (desdeSinPiso > hasta) {
      throw new BadRequestException('desde no puede ser posterior a hasta');
    }
    // INICIO OFICIAL (invariante 86): un mes anterior ⇒ vacío; si no, el
    // `desde` sube y el periodo devuelto es el subido.
    const piso = rangoConPiso(
      { desde: desdeSinPiso, hasta },
      await inicioOficialDe(this.configuracion),
    );
    const desde = piso.desde ?? desdeSinPiso;
    if (piso.vacio) return { periodo: { desde, hasta }, data: [], resumen: [] };
    const { data, error } = await this.supabase.service
      .from('gasto')
      .select(await this.listCols())
      .is('vuelo_id', null)
      // SERVICIOS no: es gasto directo del avión (vive en el tablero
      // normal). NOMINA tampoco desde el 16-oct-2026 (invariante 91): vive
      // en su propio módulo y se reparte allí en partes iguales
      // (`putRepartoIguales`); del 29-ago al 0.0.89 se administraba aquí.
      .in('categoria', ['OTRO', 'FIJO', 'INDIRECTO', 'GASOLINA', 'VISITA'])
      // La tienda es otro negocio (invariante 153): sus gastos propios
      // (p. ej. un «Otro» de la tienda) no son «otros gastos» de VuelaTour.
      .neq(COLUMNA_UNIDAD_NEGOCIO, UNIDAD_TIENDA)
      .gte('fecha_gasto', desde)
      .lte('fecha_gasto', hasta)
      .order('fecha_gasto', { ascending: false })
      .order('created_at', { ascending: false });
    if (error) throw new Error(error.message);
    const gastos = (data ?? []) as Array<Record<string, unknown>>;
    // ADITIVO (invariante 93): `estado_pago` con la migración.
    anexarEstadoPago(gastos, hoyCancun());
    const r2 = (n: number) => Math.round(n * 100) / 100;
    const resumen = new Map<
      string,
      { total: number; asignado: number; empresa: number }
    >();
    for (const g of gastos) {
      const moneda = (g.moneda as string) ?? 'MXN';
      const acc = resumen.get(moneda) ?? { total: 0, asignado: 0, empresa: 0 };
      const monto = Number(g.monto ?? 0);
      const filas = (g.repartos as Array<{ monto: unknown }> | null) ?? [];
      const sumaReparto = filas.reduce((a, r) => a + Number(r.monto), 0);
      // Asignado = reparto manual. SIN reparto: un gasto con avión propio
      // cuenta entero a ese avión SOLO si su categoría es del avión
      // (INDIRECTO); las de EMPRESA (OTRO, NOMINA, GASOLINA, FIJO, VISITA)
      // son de VuelaTour aunque traigan aeronave sellada — regla del cliente
      // 11-sep-2026, fuente única `categoriaEsDeEmpresa`, la MISMA del
      // balance/reparto/Libro Dinero: este resumen decía "asignado a aviones"
      // un dinero que ningún libro por avión carga ya. Sin nada = empresa.
      const asignado =
        filas.length > 0
          ? Math.min(sumaReparto, monto)
          : g.aeronave_id && !categoriaEsDeEmpresa(g.categoria as string | null)
            ? monto
            : 0;
      acc.total += monto;
      acc.asignado += asignado;
      acc.empresa += Math.max(0, monto - asignado);
      resumen.set(moneda, acc);
    }
    return {
      periodo: { desde, hasta },
      data: gastos,
      resumen: [...resumen.entries()].map(([moneda, v]) => ({
        moneda,
        total: r2(v.total),
        asignado_aviones: r2(v.asignado),
        empresa: r2(v.empresa),
      })),
    };
  }

  /** Reparto actual de un gasto (items + suma + remanente de empresa). */
  async getReparto(gastoId: string) {
    const gasto = (await this.findById(gastoId)) as Record<string, unknown>;
    const { data, error } = await this.supabase.service
      .from('gasto_reparto')
      .select('aeronave_id, monto, aeronave:aeronave_id(matricula)')
      .eq('gasto_id', gastoId)
      .order('monto', { ascending: false });
    if (error) throw new Error(error.message);
    const items = (data ?? []).map((r) => ({
      aeronave_id: r.aeronave_id as string,
      monto: Number(r.monto),
      matricula:
        (
          (Array.isArray(r.aeronave) ? r.aeronave[0] : r.aeronave) as {
            matricula?: string;
          } | null
        )?.matricula ?? null,
    }));
    const suma = Math.round(items.reduce((a, i) => a + i.monto, 0) * 100) / 100;
    const monto = Number(gasto.monto ?? 0);
    return {
      gasto: {
        id: gasto.id,
        categoria: gasto.categoria,
        monto,
        moneda: gasto.moneda,
        fecha_gasto: gasto.fecha_gasto,
        notas: gasto.notas,
      },
      items,
      suma,
      remanente_empresa: Math.round((monto - suma) * 100) / 100,
    };
  }

  /**
   * Reemplaza el reparto completo de un gasto (idempotente: upsert de los
   * aviones vigentes + borrado de los que salieron — nunca hay estado
   * intermedio vacío). items = [] limpia el reparto (el gasto vuelve a ser
   * 100% de la empresa, o de su avión propio si lo tiene).
   * Candados: solo gastos SIN vuelo de categorías repartibles
   * (OTRO/FIJO/INDIRECTO/NOMINA/GASOLINA/VISITA);
   * montos > 0 en la MONEDA del gasto; aviones sin repetir;
   * Σ montos <= gasto.monto (a centavos). El remanente se DERIVA, jamás se
   * persiste.
   */
  async putReparto(
    gastoId: string,
    items: Array<{ aeronave_id: string; monto: number }>,
    userId: string,
  ) {
    const gasto = (await this.findById(gastoId)) as Record<string, unknown>;
    await this.reemplazarRepartoDeGasto(gasto, items, userId);
    return this.getReparto(gastoId);
  }

  /**
   * Núcleo del reemplazo de reparto de UN gasto (candados + escritura).
   * Lo comparten putReparto y putRepartoMasivo: los candados viven aquí y
   * SOLO aquí (categoría repartible, sin vuelo, aviones activos sin repetir,
   * Σ ≤ monto, reemplazo sin estado intermedio, limpieza de aeronave_id).
   */
  private async reemplazarRepartoDeGasto(
    gasto: Record<string, unknown>,
    items: Array<{ aeronave_id: string; monto: number }>,
    userId: string,
  ) {
    const gastoId = gasto.id as string;
    // UN GASTO DE LA TIENDA NO SE REPARTE ENTRE AVIONES (invariante 153,
    // 0.0.160): no es costo de la flota. Limpiar un reparto (items vacío)
    // sí pasa.
    if (
      items.length > 0 &&
      esGastoDeTienda(gasto as { unidad_negocio?: string | null })
    ) {
      throw new BadRequestException({
        message: `Este gasto es de ${NOMBRE_TIENDA}: no se reparte entre aviones. Si en realidad es de VuelaTour, primero usa «Regresar a VuelaTour».`,
        error: 'GASTO_DE_LA_TIENDA',
      });
    }
    if (gasto.vuelo_id) {
      throw new BadRequestException(
        'Este gasto está ligado a un vuelo: su avión se controla por el vuelo, no por reparto manual.',
      );
    }
    if (!CATEGORIAS_REPARTIBLES.has(gasto.categoria as string)) {
      throw new BadRequestException(
        'Solo los gastos generales (OTRO, FIJO, INDIRECTO, NOMINA, GASOLINA, VISITA) se reparten entre aviones.',
      );
    }
    // CIERRE DE MES (invariante 89): el reparto manual cuenta por la
    // `fecha_gasto` del padre (R4): un mes cerrado no se re-reparte. Por
    // avión (invariante 105): el avión sellado, los de sus partes de HOY y
    // los de las partes NUEVAS (un avión cerrado no recibe ni suelta parte).
    await assertMesAbierto(
      this.supabase.service,
      typeof gasto.fecha_gasto === 'string'
        ? gasto.fecha_gasto.slice(0, 7)
        : null,
      'gasto',
      [
        ...(await avionesDeGastoCandado(this.supabase.service, gasto, null)),
        ...items.map((i) => i.aeronave_id),
      ],
    );
    const ids = items.map((i) => i.aeronave_id);
    if (new Set(ids).size !== ids.length) {
      throw new BadRequestException(
        'Hay un avión repetido en el reparto: junta sus montos en una sola línea.',
      );
    }
    const sumaCents = items.reduce((a, i) => a + Math.round(i.monto * 100), 0);
    const montoCents = Math.round(Number(gasto.monto ?? 0) * 100);
    if (sumaCents > montoCents) {
      throw new BadRequestException(
        `El reparto suma $${(sumaCents / 100).toFixed(2)} y el gasto es de $${(
          montoCents / 100
        ).toFixed(
          2,
        )} ${gasto.moneda as string}: ajusta los montos (lo no asignado queda como gasto de VuelaTour).`,
      );
    }
    const sb = this.supabase.service;
    // Solo aviones ACTIVOS: un parcial hacia un avión inactivo restaría CERO
    // veces (el reparto a socios solo enumera activos) sin ser empresa —
    // dinero invisible (verificación 26-ago).
    if (ids.length > 0) {
      const { data: activas, error: actErr } = await sb
        .from('aeronave')
        .select('id')
        .in('id', ids)
        .eq('activa', true);
      if (actErr) throw new Error(actErr.message);
      const okIds = new Set((activas ?? []).map((a) => a.id as string));
      const malas = ids.filter((i) => !okIds.has(i));
      if (malas.length > 0) {
        throw new BadRequestException(
          'Alguna aeronave del reparto no existe o está inactiva: solo se reparte entre aviones activos.',
        );
      }
    }
    // Reemplazo sin estado intermedio vacío: UPDATE de las filas que siguen
    // (conserva created_by original), INSERT de las nuevas (sella created_by)
    // y DELETE de las que salieron.
    const { data: previas, error: prevErr } = await sb
      .from('gasto_reparto')
      .select('aeronave_id')
      .eq('gasto_id', gastoId);
    if (prevErr) throw new Error(prevErr.message);
    const previasIds = new Set(
      (previas ?? []).map((p) => p.aeronave_id as string),
    );
    for (const item of items) {
      const monto = Math.round(item.monto * 100) / 100;
      if (previasIds.has(item.aeronave_id)) {
        const { error: upErr } = await sb
          .from('gasto_reparto')
          .update({ monto, updated_by: userId })
          .eq('gasto_id', gastoId)
          .eq('aeronave_id', item.aeronave_id);
        if (upErr) throw new Error(upErr.message);
      } else {
        const { error: insErr } = await sb.from('gasto_reparto').insert({
          gasto_id: gastoId,
          aeronave_id: item.aeronave_id,
          monto,
          created_by: userId,
          updated_by: userId,
        });
        if (insErr) {
          if (insErr.code === '23503')
            throw new BadRequestException(
              'Alguna aeronave del reparto no existe.',
            );
          throw new Error(insErr.message);
        }
      }
    }
    const del = sb.from('gasto_reparto').delete().eq('gasto_id', gastoId);
    const { error: delErr } = await (ids.length > 0
      ? del.not('aeronave_id', 'in', `(${ids.join(',')})`)
      : del);
    if (delErr) throw new Error(delErr.message);
    // El reparto SUSTITUYE al avión único: limpiar gasto.aeronave_id evita
    // el chip confuso "avión clásico + reparto" (los lectores igual ignoran
    // aeronave_id cuando hay reparto — esto es solo claridad de UI).
    if (items.length > 0 && gasto.aeronave_id) {
      await sb
        .from('gasto')
        .update({ aeronave_id: null, updated_by: userId })
        .eq('id', gastoId);
    }
  }

  /**
   * REPARTO MASIVO: aplica el MISMO reparto porcentual a varios gastos
   * generales de una vez (reemplaza el reparto vigente de cada uno).
   * Porcentaje → centavos por gasto con `repartirPorcentajeCents`
   * (centésimas de punto ENTERAS + residuo por mayor resto: con Σ = 100 %
   * cada gasto queda repartido al centavo exacto). Procesa TODOS los gastos
   * y reporta éxitos vs errores por gasto (patrón carga masiva de
   * combustibles): un gasto inválido no tumba el lote ni se omite en
   * silencio. Una línea que cae a $0.00 (porcentaje chico × monto chico)
   * manda el gasto a errores — el CHECK monto>0 de gasto_reparto no admite
   * ceros y omitir la línea callado mentiría el reparto pedido.
   */
  async putRepartoMasivo(
    dto: {
      gasto_ids: string[];
      items: Array<{ aeronave_id: string; porcentaje: number }>;
    },
    userId: string,
  ) {
    const avionIds = dto.items.map((i) => i.aeronave_id);
    if (new Set(avionIds).size !== avionIds.length) {
      throw new BadRequestException(
        'Hay un avión repetido en el reparto: junta sus porcentajes en una sola línea.',
      );
    }
    // Σ porcentajes ≤ 100.00 en CENTÉSIMAS enteras (nunca sumar floats:
    // 33.33+33.33+33.34 en float no da 100 exacto).
    const centesimas = dto.items.map((i) => Math.round(i.porcentaje * 100));
    const totalCentesimas = centesimas.reduce((a, c) => a + c, 0);
    if (totalCentesimas > 10000) {
      throw new BadRequestException(
        `Los porcentajes suman ${(totalCentesimas / 100).toFixed(2)}% y el máximo es 100.00%: ajusta las líneas (lo no asignado queda como gasto de VuelaTour).`,
      );
    }
    // Aviones ACTIVOS validados UNA vez para todo el lote (mismo candado que
    // el reparto individual, que igual lo re-verifica por gasto).
    const sb = this.supabase.service;
    const { data: activas, error: actErr } = await sb
      .from('aeronave')
      .select('id')
      .in('id', avionIds)
      .eq('activa', true);
    if (actErr) throw new Error(actErr.message);
    const okIds = new Set((activas ?? []).map((a) => a.id as string));
    if (avionIds.some((i) => !okIds.has(i))) {
      throw new BadRequestException(
        'Alguna aeronave del reparto no existe o está inactiva: solo se reparte entre aviones activos.',
      );
    }
    const gastoIds = [...new Set(dto.gasto_ids)];
    const { data: gastosData, error: gErr } = await sb
      .from('gasto')
      .select(
        'id, vuelo_id, categoria, monto, moneda, aeronave_id, fecha_gasto',
      )
      .in('id', gastoIds);
    if (gErr) throw new Error(gErr.message);
    const porId = new Map(
      ((gastosData ?? []) as Array<Record<string, unknown>>).map((g) => [
        g.id as string,
        g,
      ]),
    );
    const errores: Array<{ gasto_id: string; error: string }> = [];
    let exitos = 0;
    const porcentajes = dto.items.map((i) => i.porcentaje);
    for (const gastoId of gastoIds) {
      const gasto = porId.get(gastoId);
      if (!gasto) {
        errores.push({ gasto_id: gastoId, error: 'El gasto no existe.' });
        continue;
      }
      const montoCents = Math.round(Number(gasto.monto ?? 0) * 100);
      const partes = repartirPorcentajeCents(montoCents, porcentajes);
      const lineaCero = partes.findIndex((c) => c <= 0);
      if (lineaCero >= 0) {
        errores.push({
          gasto_id: gastoId,
          error: `El ${dto.items[lineaCero].porcentaje}% de $${(
            montoCents / 100
          ).toFixed(
            2,
          )} ${(gasto.moneda as string) ?? ''} queda en $0.00: este gasto necesita reparto manual.`,
        });
        continue;
      }
      const items = dto.items.map((i, idx) => ({
        aeronave_id: i.aeronave_id,
        monto: partes[idx] / 100,
      }));
      try {
        await this.reemplazarRepartoDeGasto(gasto, items, userId);
        exitos += 1;
      } catch (err) {
        errores.push({
          gasto_id: gastoId,
          error:
            err instanceof BadRequestException
              ? err.message
              : err instanceof Error
                ? err.message
                : 'No se pudo aplicar el reparto.',
        });
      }
    }
    this.logger.log(
      `Reparto masivo: ${exitos} gastos repartidos, ${errores.length} con error (usuario ${userId})`,
    );
    return { procesados: gastoIds.length, exitos, errores };
  }

  /**
   * NÓMINA: REPARTO EN PARTES IGUALES (16-oct-2026, API 0.0.90, invariante
   * 91) — `POST /v1/expenses/reparto-iguales`. Cada pago se reparte POR
   * SEPARADO en partes iguales (centavos enteros, Σ == monto, sin
   * remanente) entre los aviones ACTIVOS elegidos; el residuo de centavos
   * rota entre los aviones a lo largo del lote con un cursor por moneda
   * (aritmética y textos en `reparto-iguales.util.ts`, PURO).
   * `aeronave_ids: []` QUITA el reparto. `simular` no escribe nada: calcula
   * y valida con las MISMAS reglas, así que la vista previa es lo que se
   * aplica.
   *
   * Orden: (1) aviones en UNA lectura — alguno inexistente o inactivo ⇒ 400
   * AERONAVE_INACTIVA ANTES de leer o escribir gastos; (2) pagos en lotes
   * ≤ 150 y quién ya tenía reparto (`gastosConReparto`, paginada); (3)
   * validación POR PAGO (un pago inválido no tumba el lote): no existe,
   * categoría no repartible, con vuelo, alguna parte en 0 ¢ y mes cerrado
   * (`assertMesAbierto` por su `fecha_gasto`, invariante 89); (4) al
   * aplicar, SECUENCIAL por pago, el núcleo de siempre
   * `reemplazarRepartoDeGasto` (sus candados viven allí y solo allí): una
   * HttpException ⇒ su código y texto; otra cosa ⇒ ERROR + `logger.warn`.
   */
  async putRepartoIguales(
    dto: { gasto_ids: string[]; aeronave_ids: string[]; simular?: boolean },
    userId: string,
  ): Promise<RespuestaRepartoIguales> {
    const simulado = dto.simular === true;
    const quitar = dto.aeronave_ids.length === 0;
    const sb = this.supabase.service;

    // (1) Aviones: UNA lectura y un 400 del LOTE antes de tocar nada.
    let aeronaves: Array<{ id: string; matricula: string | null }> = [];
    if (!quitar) {
      const pedidos = [...new Set(dto.aeronave_ids)];
      const { data, error } = await sb
        .from('aeronave')
        .select('id, matricula, activa')
        .in('id', pedidos);
      if (error) throw new Error(error.message);
      const porId = new Map(
        ((data ?? []) as Array<Record<string, unknown>>).map((a) => [
          String(a.id),
          a,
        ]),
      );
      const malas = pedidos.filter((id) => porId.get(id)?.activa !== true);
      if (malas.length > 0) {
        throw new BadRequestException({
          message: MENSAJE_AERONAVE_INACTIVA,
          error: CODIGO_REPARTO_IGUALES.AERONAVE_INACTIVA,
          details: { aeronave_ids: malas },
        });
      }
      aeronaves = pedidos
        .map((id) => {
          const m = porId.get(id)?.matricula;
          return { id, matricula: typeof m === 'string' ? m : null };
        })
        .sort(compararAvionesPorMatricula);
    }
    const n = aeronaves.length;

    // (2) Pagos en lotes ≤ 150 y quién ya tenía reparto.
    const ids = [...new Set(dto.gasto_ids)];
    const leidos = new Map<string, Record<string, unknown>>();
    for (let i = 0; i < ids.length; i += REPARTO_IGUALES_LOTE_LECTURA) {
      const { data, error } = await sb
        .from('gasto')
        .select(GASTO_REPARTO_IGUALES_COLS)
        .in('id', ids.slice(i, i + REPARTO_IGUALES_LOTE_LECTURA));
      if (error) throw new Error(error.message);
      for (const g of (data ?? []) as Array<Record<string, unknown>>) {
        if (typeof g.id === 'string') leidos.set(g.id, g);
      }
    }
    const conReparto = await gastosConReparto(sb, [...leidos.keys()]);
    const encontrados = [...leidos.values()].sort((a, b) =>
      compararPagosPorFecha(
        {
          id: String(a.id),
          fecha_gasto: typeof a.fecha_gasto === 'string' ? a.fecha_gasto : null,
        },
        {
          id: String(b.id),
          fecha_gasto: typeof b.fecha_gasto === 'string' ? b.fecha_gasto : null,
        },
      ),
    );

    // (3) Validación POR PAGO (igual en `simular` y al aplicar).
    const errores = new Map<string, ErrorRepartoIguales>();
    const validos: Array<Record<string, unknown>> = [];
    for (const g of encontrados) {
      const id = String(g.id);
      const categoria = typeof g.categoria === 'string' ? g.categoria : null;
      const totalCents = centavosDe(g.monto) ?? 0;
      if (!categoria || !CATEGORIAS_REPARTIBLES.has(categoria)) {
        errores.set(id, {
          code: CODIGO_REPARTO_IGUALES.CATEGORIA_NO_REPARTIBLE,
          message: mensajeCategoriaNoRepartible(categoria),
        });
        continue;
      }
      if (g.vuelo_id) {
        errores.set(id, {
          code: CODIGO_REPARTO_IGUALES.GASTO_CON_VUELO,
          message: MENSAJE_GASTO_CON_VUELO,
        });
        continue;
      }
      if (!quitar && totalCents < n) {
        errores.set(id, {
          code: CODIGO_REPARTO_IGUALES.MONTO_MUY_CHICO,
          message: mensajeMontoMuyChico(
            totalCents,
            typeof g.moneda === 'string' ? g.moneda : null,
            n,
          ),
        });
        continue;
      }
      try {
        // Por avión (invariante 105): el sellado, sus partes de hoy y los
        // aviones que reciben la parte nueva.
        await assertMesAbierto(
          sb,
          typeof g.fecha_gasto === 'string' ? g.fecha_gasto.slice(0, 7) : null,
          'gasto',
          [
            ...(await avionesDeGastoCandado(sb, g, null)),
            ...aeronaves.map((a) => a.id),
          ],
        );
      } catch (err) {
        const e = errorRepartoDeExcepcion(err);
        if (!e.esHttp) {
          this.logger.warn(
            `Reparto en partes iguales: no se pudo revisar el mes del pago ${id}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
        errores.set(id, { code: e.code, message: e.message });
        continue;
      }
      validos.push(g);
    }
    const plan = quitar
      ? new Map<string, number[]>()
      : planRepartoIguales(
          validos.map((g) => ({
            id: String(g.id),
            moneda: typeof g.moneda === 'string' ? g.moneda : 'MXN',
            totalCents: centavosDe(g.monto) ?? 0,
          })),
          n,
        );

    // (4) Aplicar: secuencial, el núcleo de siempre por pago.
    if (!simulado) {
      for (const g of validos) {
        const id = String(g.id);
        const cents = plan.get(id) ?? [];
        const items = quitar
          ? []
          : aeronaves.map((a, i) => ({
              aeronave_id: a.id,
              monto: montoDeCentavos(cents[i]),
            }));
        try {
          await this.reemplazarRepartoDeGasto(g, items, userId);
        } catch (err) {
          const e = errorRepartoDeExcepcion(err);
          if (!e.esHttp) {
            this.logger.warn(
              `Reparto en partes iguales: falló el pago ${id}: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
          errores.set(id, { code: e.code, message: e.message });
        }
      }
    }

    // Respuesta: encontrados por fecha e id; los que no existen al final,
    // en el orden pedido.
    const gastos: GastoRepartoIguales[] = encontrados.map((g) => {
      const id = String(g.id);
      const error = errores.get(id) ?? null;
      const cents = plan.get(id) ?? [];
      const totalCents = centavosDe(g.monto);
      return {
        gasto_id: id,
        fecha_gasto: typeof g.fecha_gasto === 'string' ? g.fecha_gasto : null,
        monto: totalCents == null ? null : montoDeCentavos(totalCents),
        moneda: typeof g.moneda === 'string' ? g.moneda : null,
        ok: error == null,
        ya_repartido: conReparto.has(id),
        partes:
          error || quitar
            ? []
            : aeronaves.map((a, i) => ({
                aeronave_id: a.id,
                matricula: a.matricula,
                monto: montoDeCentavos(cents[i]),
              })),
        error,
      };
    });
    for (const id of ids) {
      if (leidos.has(id)) continue;
      gastos.push({
        gasto_id: id,
        fecha_gasto: null,
        monto: null,
        moneda: null,
        ok: false,
        ya_repartido: false,
        partes: [],
        error: {
          code: CODIGO_REPARTO_IGUALES.GASTO_NO_EXISTE,
          message: MENSAJE_GASTO_NO_EXISTE,
        },
      });
    }
    const totales = totalesRepartoIguales(
      encontrados
        .filter((g) => !errores.has(String(g.id)))
        .map((g) => ({
          moneda: typeof g.moneda === 'string' ? g.moneda : 'MXN',
          totalCents: centavosDe(g.monto) ?? 0,
          partesCents: quitar ? [] : (plan.get(String(g.id)) ?? []),
        })),
      aeronaves,
    );
    const aplicados = gastos.filter((g) => g.ok).length;
    const conError = gastos.length - aplicados;
    this.logger.log(
      `Reparto en partes iguales${simulado ? ' (SIMULACIÓN, sin escribir)' : ''}: ${aplicados} de ${gastos.length} pagos ${
        quitar
          ? 'sin reparto (se quitó)'
          : `entre ${n} aviones (${aeronaves.map((a) => a.matricula ?? a.id).join(', ')})`
      }, ${conError} con error (usuario ${userId})`,
    );
    return {
      simulado,
      quitar,
      aeronaves,
      gastos,
      totales,
      aplicados,
      errores: conError,
    };
  }
}

/**
 * Alta por la suma (invariante 76): el error de la liga, ya con el gasto
 * RETIRADO, con «No se registró el gasto: » y `details.compensado: true`. Un
 * error que no es HTTP (la base no respondió como se esperaba) sale como 500
 * GASTO_NO_REGISTRADO con el detalle técnico (el gasto ya se retiró).
 */
function errorAltaConCargosCompensada(err: unknown): HttpException {
  if (err instanceof HttpException) {
    const cuerpo = cuerpoDeHttpException(err);
    return new HttpException(
      {
        ...cuerpo.resto,
        message: conPrefijoNoSeRegistro(cuerpo.message),
        details: { ...cuerpo.details, compensado: true },
      },
      err.getStatus(),
    );
  }
  return new InternalServerErrorException({
    message: MENSAJE_GASTO_NO_REGISTRADO,
    error: 'GASTO_NO_REGISTRADO',
    details: {
      compensado: true,
      tecnico: err instanceof Error ? err.message : String(err),
    },
  });
}

/** Replay del alta por la suma: el error de la liga con `details.gasto_id`. */
function errorConGastoId(err: unknown, gastoId: string): unknown {
  if (!(err instanceof HttpException)) return err;
  const cuerpo = cuerpoDeHttpException(err);
  return new HttpException(
    {
      ...cuerpo.resto,
      message: cuerpo.message,
      details: { ...cuerpo.details, gasto_id: gastoId },
    },
    err.getStatus(),
  );
}

/** `{message, details, resto}` del cuerpo de una HttpException. */
function cuerpoDeHttpException(err: HttpException): {
  message: string;
  details: Record<string, unknown>;
  resto: Record<string, unknown>;
} {
  const r = err.getResponse();
  const obj: Record<string, unknown> =
    r && typeof r === 'object'
      ? { ...(r as Record<string, unknown>) }
      : { message: String(r) };
  const message = typeof obj.message === 'string' ? obj.message : err.message;
  const details =
    obj.details &&
    typeof obj.details === 'object' &&
    !Array.isArray(obj.details)
      ? { ...(obj.details as Record<string, unknown>) }
      : {};
  delete obj.message;
  delete obj.details;
  return { message, details, resto: obj };
}
