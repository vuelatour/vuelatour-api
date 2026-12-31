import { assertMesAbierto } from '../../common/cierre-mes.lector';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';
import type { Rol } from '../../common/types/auth.types';
import {
  CODIGO_CAJA_AJENA_SOLO_CONSULTA,
  CODIGO_CAJA_DESTINO_SOLO_CONSULTA,
  CODIGO_CAJA_FONDEADA_SOLO_CONSULTA,
  CODIGO_CAJA_PROPIA_SOLO_CONSULTA,
  CODIGO_CAJA_SOLO_DIRECCION,
  MENSAJE_CAJA_PROPIA_SOLO_CONSULTA,
  MENSAJE_CAJA_SOLO_DIRECCION,
  cajaAjenaSoloConsulta,
  cajaFondeadaSoloConsulta,
  cajaPropiaSoloConsulta,
  cajaSoloConsulta,
  esAdministracion,
  esDireccion,
  mensajeCajaAjenaSoloConsulta,
  mensajeCajaDestinoSoloConsulta,
  mensajeCajaFondeadaSoloConsulta,
  rolMueveCajas,
  rolVeFondo,
  type FondoConDueno,
  type FondoConOrigen,
} from '../../common/roles.util';
import { PyservicesService } from '../pyservices/pyservices.service';
import {
  CONCEPTO_CAJA,
  MOTIVO_CAMBIO_MONTO,
  MOTIVO_CIERRE,
  MOTIVO_REAPERTURA,
  TIPO_CAMBIO_FONDO,
  TIPO_GASTO_CAJA,
  TIPO_REPOSICION,
  deltaCambioFondo,
  efectivoPorPagarDeCaja,
  efectivoQueCuentaEnCaja,
  efectoMovimientoCaja,
  etiquetaAjusteDeFondo,
  etiquetaCambioFondo,
  historialConSaldo,
  lecturaFondo,
  porReponerCaja,
  round2,
  saldadoPorReposicion,
  saldoCaja,
  tramoDeReposicion,
  tramoPendiente,
  type EntradaConSaldo,
  type EntradaHistorialCaja,
  type TramoReposicion,
} from '../../common/caja-chica-saldo.util';
import {
  gastosPendientesDe,
  montoFondoDe,
  resumenCajaMadre,
  type ConteoMonto,
  type EventoFondoMadre,
} from '../../common/caja-chica-madre.util';
import {
  armarExcelCaja,
  fechaDmy,
  montoTexto,
  tablaXlsxDeCaja,
  type ExtraGastoXlsx,
  type ModoExcelCaja,
} from './caja-chica-reposicion-xlsx';
// Gastos por pagar (invariante 93, revisión P7): resalte en el Excel de UNA
// reposición de los marcados pagados después de registrarla (best-effort).
import { marcadosPagadosEnBitacora } from './gasto-marcado-pagado.lector';
import { etiquetaCategoriaGasto } from '../../common/categoria-gasto.util';
import {
  leerUbicacionBalance,
  type BalanceDeGasto,
} from '../../common/ubicacion-balance-lector';
import { hoyCancun, restarMeses } from '../../common/fecha-cancun.util';
import { inicioOficialDe } from '../../common/inicio-oficial.util';
// GASTOS «POR PAGAR» (19-oct-2026, invariante 93): un EFECTIVO por pagar
// vigente NO es del libro (saldo, por reponer, reposición): entra con su
// fecha real al marcarse pagado. Sonda ÚNICA de la columna; la regla de qué
// efectivo cuenta vive en `efectivoQueCuentaEnCaja` (common/caja-chica-saldo,
// la MISMA de la alerta de caja en negativo; revisión P13).
import {
  colsPorPagar,
  porPagarDisponible,
} from '../../common/por-pagar-disponible.util';
import {
  estadoPagoGasto,
  type EstadoPagoGasto,
} from '../expenses/por-pagar.util';
import { ConfiguracionService } from '../configuracion/configuracion.service';
import {
  CambiarMontoFondoDto,
  CerrarFondoDto,
  CreateCajaMovimientoDto,
  CreateFondoDto,
  ListFondosQuery,
  MI_CAJA_HISTORIAL_LIMIT_DEFAULT,
  MI_CAJA_HISTORIAL_MESES_ATRAS,
  MiCajaHistorialQuery,
  MonedaCaja,
  ReabrirFondoDto,
  TipoMovimientoCaja,
  UpdateCajaMovimientoDto,
  UpdateFondoDto,
} from './dto/caja-chica.dto';

// `usuario.estado` (23-dic-2026, invariante 155): el panel avisa cuando el
// dueño de una caja ABIERTA ya está dado de baja.
const FONDO_COLS =
  'id, usuario_id, moneda, activo, es_acumulada, monto_fondo, fondo_origen_id, notas, created_at, updated_at, usuario:usuario!usuario_id(nombre, email, rol, estado)';
// `cambio_fondo_id`: el AJUSTE que nació de un cambio de fondo o de un cierre.
const MOV_COLS =
  'id, fondo_id, tipo, monto, moneda, fecha, autorizado_por, referencia, notas, registrado_por, espejo_de_id, cambio_fondo_id, created_at';
/** Bitácora del fondo (`caja_chica_fondo_cambio`, migración 20261223000001). */
const CAMBIO_COLS =
  'id, fondo_id, motivo, fecha, monto_anterior, monto_nuevo, fondo_origen_id, notas, created_by, created_at';

/** Un renglón de la bitácora del fondo. */
type CambioFondoRow = {
  id: string;
  fondo_id: string;
  motivo: string;
  fecha: string;
  monto_anterior: number | string | null;
  monto_nuevo: number | string | null;
  fondo_origen_id: string | null;
  notas: string | null;
  created_by: string | null;
  created_at: string;
  creador?: unknown;
};

/** Código de «esta caja está cerrada» (409). */
export const CODIGO_CAJA_CERRADA = 'CAJA_CERRADA';

/**
 * Reabrir, cambiar el monto y cerrar cuando los encadena `updateFondo` (el
 * PATCH del fondo): «quién mueve esta caja» ya se decidió UNA vez, con la
 * caja como estaba ANTES de la petición. Si el mismo PATCH cambió además el
 * vínculo, volver a preguntar con el vínculo nuevo rechazaría el segundo paso
 * con el primero ya escrito. Solo lo pasa `updateFondo`; las rutas no.
 */
type PasoDeUpdateFondo = { quienMueveYaRevisado?: boolean };
const YA_REVISADO: PasoDeUpdateFondo = { quienMueveYaRevisado: true };

/** Lo que el diálogo «Cerrar caja» enseña antes de confirmar. */
export type DatosCierreCaja = {
  fondo_id: string;
  usuario_id: string;
  nombre: string | null;
  moneda: string;
  activo: boolean;
  es_acumulada: boolean;
  /** Fondo asignado (nominal); null = sin monto fijo. */
  monto_fondo: number | null;
  /** Saldo crudo del libro (última fila; 0 sin libro). */
  saldo_libro: number;
  /** Efectivo que la persona conserva según el libro (≥ 0). */
  efectivo_en_caja: number;
  /** Lo que la empresa le debe según el libro (≥ 0). */
  se_le_debe: number;
  /** Lo por reponer de su tarjeta (≥ 0). */
  por_reponer: number;
  /** Gastos sin reponer (desde su última reposición). */
  gastos_pendientes: ConteoMonto;
  /** El dueño ya está dado de baja en Usuarios. */
  usuario_inactivo: boolean;
  /** Caja que la fondea (recibe la devolución y recupera el fondo). */
  caja_madre: { fondo_id: string; nombre: string | null } | null;
  puede_cerrar: boolean;
  codigo_bloqueo: string | null;
  motivo_bloqueo: string | null;
};

type CajaMov = {
  tipo: string;
  monto: number | string;
  fecha?: string;
  created_at?: string;
};

type FondoRow = Record<string, unknown> & {
  id: string;
  usuario_id: string;
  moneda: string;
  es_acumulada?: boolean;
  monto_fondo?: number | string | null;
  usuario?: unknown;
};

/**
 * Gasto EFECTIVO «por pagar» vigente de la caja (invariante 93): aún no sale
 * de la caja. Lista ADITIVA `por_pagar` del detalle y de `/caja-chica/me`.
 */
export type GastoPorPagarCaja = {
  id: string;
  fecha_gasto: string;
  monto: number;
  moneda: string;
  categoria: string | null;
  concepto: string;
  estado_pago: EstadoPagoGasto;
};

/** Texto de un valor de PostgREST (texto o número); otro tipo ⇒ ''. */
function txt(v: unknown): string {
  return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';
}

/** Primera línea de las notas, el lugar o la etiqueta de la categoría. */
function conceptoGastoCaja(g: Record<string, unknown>): string {
  const linea = txt(g.notas).split('\n')[0].trim();
  if (linea) return linea;
  const lugar = txt(g.lugar).trim();
  if (lugar) return lugar;
  return etiquetaCategoriaGasto((g.categoria as string | null) ?? null);
}

/**
 * Lista `por_pagar` (orden por fecha, luego captura e id) y su total en la
 * moneda del fondo (centavos enteros).
 */
function listaPorPagarCaja(
  gastos: Array<Record<string, unknown>>,
  hoy: string,
): { lista: GastoPorPagarCaja[]; total: number } {
  const ordenados = [...gastos].sort((a, b) => {
    const fa = txt(a.fecha_gasto);
    const fb = txt(b.fecha_gasto);
    if (fa !== fb) return fa < fb ? -1 : 1;
    const ca = txt(a.created_at);
    const cb = txt(b.created_at);
    if (ca !== cb) return ca < cb ? -1 : 1;
    return txt(a.id) < txt(b.id) ? -1 : 1;
  });
  let cents = 0;
  const lista = ordenados.map((g): GastoPorPagarCaja => {
    const monto = Number(g.monto);
    cents += Number.isFinite(monto) ? Math.round(monto * 100) : 0;
    return {
      id: txt(g.id),
      fecha_gasto: txt(g.fecha_gasto).slice(0, 10),
      monto: Number.isFinite(monto) ? monto : 0,
      moneda: txt(g.moneda),
      categoria: (g.categoria as string | null) ?? null,
      concepto: conceptoGastoCaja(g),
      estado_pago: estadoPagoGasto(g, hoy),
    };
  });
  return { lista, total: cents / 100 };
}

/** Entrada del libro unificado (movimiento de caja o gasto en efectivo). */
type EntradaLibro = EntradaHistorialCaja & {
  id: string;
  tipo: string;
  moneda: string;
  /** Mismo criterio que el panel: mov → notas ?? referencia; gasto → notas ?? etiqueta de categoría. */
  descripcion: string | null;
  notas: string | null;
  referencia: string | null;
  categoria: string | null;
  lugar: string | null;
  vuelo_id: string | null;
  vuelo_folio: number | null;
  registrado_por_nombre: string | null;
  autorizado_por_nombre: string | null;
  /**
   * Nombre a mostrar cuando NO es el del tipo (23-dic-2026, invariante 155):
   * el renglón «Aumento de fondo» y el AJUSTE que nació de un cambio de
   * fondo o de un cierre. null = el nombre del tipo (`CONCEPTO_CAJA`).
   */
  etiqueta: string | null;
  /** Renglón de la bitácora del fondo que lo originó (o null). */
  cambio_fondo_id: string | null;
  /** Solo gastos y solo con la migración (invariante 93; en el libro, PAGADO). */
  por_pagar?: boolean;
  estado_pago?: EstadoPagoGasto;
};

/** «De $5,000.00 a $7,000.00» (sin monto de un lado: «sin monto fijo»). */
function textoCambioFondo(anterior: unknown, nuevo: unknown): string {
  const a = montoFondoDe(anterior);
  const n = montoFondoDe(nuevo);
  return `De ${a != null ? montoTexto(a) : 'sin monto fijo'} a ${n != null ? montoTexto(n) : 'sin monto fijo'}`;
}

/**
 * Columnas de PRESENTACIÓN de los gastos del Excel de reposición (consulta
 * aparte por id: el libro —montos, orden y saldo— sigue saliendo SOLO de
 * `cargarLibro`, y el detalle/app no cargan embeds que no usan).
 */
const GASTO_XLSX_COLS =
  'id, estatus_comprobante, estatus_facturacion, capturado_en, created_at, aeronave:aeronave!aeronave_id(matricula), creador:usuario!created_by(nombre)';

/** Ids por consulta `.in(...)` (la URL de PostgREST no crece sin tope). */
const LOTE_IDS = 200;

/**
 * Ids por `.in(...)` de las lecturas de «a quién se repuso» (invariante 83):
 * uuids de 36 caracteres ⇒ ≤ 150 por consulta mantiene la URL corta.
 */
const LOTE_ESPEJOS = 150;

/** Libros de cajas hijas que se cargan a la vez (invariante 83). */
const TOPE_LIBROS_HIJAS = 4;

/**
 * Caja (y su dueño, nombre VIVO) de la REPOSICIÓN que originó un espejo
 * (invariante 83): el renglón «Reintegro a dirección» de la caja madre dice
 * a quién se le repuso.
 */
export type RepuestoA = {
  fondo_id: string;
  usuario_id: string;
  nombre: string | null;
};

/**
 * Una caja que ESTA caja fondea (`fondo_origen_id` = esta), con lo que tiene
 * por reponer según la MISMA fuente que su tarjeta y su Excel (invariante 83).
 */
export type CajaFondeada = {
  fondo_id: string;
  usuario_id: string;
  nombre: string | null;
  moneda: string;
  activo: boolean;
  por_reponer: number;
  ultima_reposicion: { fecha: string; monto: number } | null;
  // ADITIVOS (27-oct-2026, fondo consolidado de la caja madre): lo que la
  // madre necesita ver de cada colaborador, de SU libro.
  /** Fondo asignado (nominal); null = sin fijar. */
  monto_fondo: number | null;
  es_acumulada: boolean;
  /** Saldo crudo de su libro = efectivo que conserva (última fila; 0 sin libro). */
  saldo_libro: number;
  /** Gastos de su tramo pendiente (desde su última reposición). */
  gastos_pendientes: ConteoMonto;
};

/** `fn` sobre cada elemento con a lo más `tope` promesas vivas; mismo orden. */
async function mapConTope<T, R>(
  items: T[],
  tope: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let siguiente = 0;
  const trabajador = async () => {
    while (siguiente < items.length) {
      const i = siguiente++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(tope, items.length) }, trabajador),
  );
  return out;
}

/** PostgREST devuelve el embed como objeto o arreglo según la relación. */
function unwrapEmbed<T>(v: unknown): T | null {
  const x: unknown = Array.isArray(v) ? (v as unknown[])[0] : v;
  return x && typeof x === 'object' ? (x as T) : null;
}

function nombreEmbed(v: unknown): string | null {
  const n = unwrapEmbed<{ nombre?: unknown }>(v)?.nombre;
  return typeof n === 'string' && n ? n : null;
}

/**
 * El saldo del fondo (y el saldo corrido del historial) se calcula SOLO con
 * `src/common/caja-chica-saldo.util.ts` — fuente única compartida con la
 * alerta de caja en negativo. Aquí no hay fórmulas de dinero.
 */
@Injectable()
export class CajaChicaService {
  private readonly logger = new Logger(CajaChicaService.name);

  constructor(
    private readonly supabase: SupabaseService,
    // Excel de la reposición (24-sep-2026). @Optional: los specs construyen
    // el servicio con un solo argumento posicional.
    @Optional() private readonly pyservices?: PyservicesService,
    // Inicio oficial (invariante 86): SOLO para no ofrecer «Ver en balance…»
    // de un libro anterior al inicio. Saldo, libro y orden no lo usan.
    @Optional() private readonly configuracion?: ConfiguracionService,
  ) {}

  /**
   * Última REPOSICIÓN del fondo (fecha y monto) — null si nunca ha habido.
   * Pedido de oficina 14-ago: verla de un vistazo en lista y detalle.
   */
  private ultimaReposicion(
    movs: CajaMov[],
  ): { fecha: string; monto: number } | null {
    const mejor = this.ultimaReposicionMov(movs);
    return mejor ? { fecha: mejor.fecha!, monto: Number(mejor.monto) } : null;
  }

  /** La fila de la última REPOSICIÓN (fecha más reciente; a igual fecha, la
   *  registrada al último), o null si nunca ha habido. */
  private ultimaReposicionMov(movs: CajaMov[]): CajaMov | null {
    let mejor: CajaMov | null = null;
    for (const m of movs) {
      if (m.tipo !== TipoMovimientoCaja.REPOSICION || !m.fecha) continue;
      if (
        !mejor ||
        m.fecha > mejor.fecha! ||
        (m.fecha === mejor.fecha &&
          (m.created_at ?? '') > (mejor.created_at ?? ''))
      ) {
        mejor = m;
      }
    }
    return mejor;
  }

  /**
   * ÚLTIMA reposición del fondo ACTIVO del usuario — fecha (YYYY-MM-DD) y
   * sello de registro (`created_at`) — o null si no tiene fondo activo, si
   * el fondo es de OTRA moneda o si nunca se le ha repuesto. La usa
   * `expenses.assertOwnEnVentana` (candado 1-sep-2026, `GASTO_EN_REPOSICION`)
   * con `saldadoPorReposicion`: un gasto EFECTIVO que el libro pone ANTES de
   * esa reposición ya quedó saldado y no se corrige/borra desde la app —
   * solo oficina. El sello decide el MISMO día (27-oct-2026): un gasto del
   * día de la reposición capturado DESPUÉS de registrarla sigue pendiente.
   */
  async ultimaReposicionDe(
    usuarioId: string,
    moneda: string,
  ): Promise<{ fecha: string; created_at: string | null } | null> {
    const { data: fondo, error } = await this.supabase.service
      .from('caja_chica_fondo')
      .select('id, moneda')
      .eq('usuario_id', usuarioId)
      .eq('activo', true)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!fondo || (fondo as { moneda: string }).moneda !== moneda) return null;
    const { data: movs, error: movErr } = await this.supabase.service
      .from('caja_chica_movimiento')
      .select('tipo, monto, fecha, created_at')
      .eq('fondo_id', (fondo as { id: string }).id)
      .eq('tipo', TipoMovimientoCaja.REPOSICION);
    if (movErr) throw new Error(movErr.message);
    const mejor = this.ultimaReposicionMov(movs ?? []);
    return mejor
      ? { fecha: mejor.fecha!, created_at: mejor.created_at ?? null }
      : null;
  }

  // ===== Fondos =====

  async listFondos(filters: ListFondosQuery, actorRol?: Rol, actorId?: string) {
    let q = this.supabase.service
      .from('caja_chica_fondo')
      .select(FONDO_COLS, { count: 'exact' })
      .order('created_at', { ascending: true })
      .range(filters.offset, filters.offset + filters.limit - 1);
    if (typeof filters.activo === 'boolean') q = q.eq('activo', filters.activo);
    else q = q.eq('activo', true);

    const { data: fondos, error, count } = await q;
    if (error) throw new Error(error.message);
    // CAJA DE DIRECCIÓN (invariante 122): Administración no la ve (ni en el
    // conteo).
    const todas = fondos ?? [];
    const rows = todas.filter((f) =>
      rolVeFondo(actorRol, f as unknown as FondoConDueno),
    );
    const ocultos = todas.length - rows.length;

    const fondoIds = rows.map((f) => (f as { id: string }).id);
    const usuarioIds = rows.map(
      (f) => (f as { usuario_id: string }).usuario_id,
    );
    const soloCerradas = filters.activo === false;
    const [movsByFondo, efectivoByUsuario, madres, cierres, cerradas] =
      await Promise.all([
        this.movsByFondos(fondoIds),
        this.efectivoByUsuarios(usuarioIds),
        // Dueño de cada caja madre de la página (invariante 158): de las
        // filas ya leídas; consulta de más solo si una madre no vino.
        this.duenosDeMadres(todas, rows, actorId, actorRol),
        // ADITIVOS (23-dic-2026, invariante 155), best-effort: cuándo y
        // quién cerró cada caja de la lista de CERRADAS, y cuántas cerradas
        // hay para el interruptor «Ver cajas cerradas» de la lista normal.
        soloCerradas ? this.cierresDeFondos(fondoIds) : Promise.resolve(null),
        soloCerradas
          ? Promise.resolve(null)
          : this.contarCajasCerradas(actorRol),
      ]);

    const data = rows.map((f) => {
      const fo = f as Record<string, unknown> & {
        id: string;
        usuario_id: string;
        moneda: string;
      };
      const efectivo = (efectivoByUsuario.get(fo.usuario_id) ?? []).filter(
        (g) => g.moneda === fo.moneda,
      );
      return {
        ...fo,
        saldo: saldoCaja(
          movsByFondo.get(fo.id) ?? [],
          efectivo,
          fo.es_acumulada === true,
        ),
        ultima_reposicion: this.ultimaReposicion(movsByFondo.get(fo.id) ?? []),
        ...(cierres ? { cierre: cierres.get(fo.id) ?? null } : {}),
        // ADITIVO (28-dic-2026, invariante 157): ¿quien pregunta tiene esta
        // caja en solo consulta (es la suya y la fondea otra)? Sin la llave =
        // no se supo quién pregunta.
        ...(actorId
          ? {
              caja_propia_solo_consulta: cajaPropiaSoloConsulta(
                actorId,
                actorRol,
                fo,
              ),
            }
          : {}),
        // ADITIVO (30-dic-2026, invariante 158): ¿quien pregunta NO mueve
        // esta caja? (la suya fondeada por otra, o fondeada por una caja que
        // no es la suya). Sin la llave = no se supo quién pregunta o no se
        // pudo leer a la caja madre.
        ...this.llaveSoloConsulta(fo, madres, actorId, actorRol),
      };
    });

    return {
      data,
      count: Math.max(0, (count ?? 0) - ocultos),
      limit: filters.limit,
      offset: filters.offset,
      ...(cerradas != null ? { cerradas } : {}),
    };
  }

  /**
   * Último CIERRE de cada caja (fecha, quién y notas), de la bitácora del
   * fondo. BEST-EFFORT: si la lectura falla ⇒ null (warn) y la lista sale sin
   * la llave. Una caja cerrada antes del 23-dic-2026 no tiene renglón.
   */
  private async cierresDeFondos(
    fondoIds: string[],
  ): Promise<Map<
    string,
    { fecha: string; por_nombre: string | null; notas: string | null }
  > | null> {
    const out = new Map<
      string,
      { fecha: string; por_nombre: string | null; notas: string | null }
    >();
    if (fondoIds.length === 0) return out;
    try {
      const { data, error } = await this.supabase.service
        .from('caja_chica_fondo_cambio')
        .select(`${CAMBIO_COLS}, creador:usuario!created_by(nombre)`)
        .in('fondo_id', fondoIds)
        .eq('motivo', MOTIVO_CIERRE);
      if (error) throw new Error(error.message);
      const filas = [...((data ?? []) as unknown as CambioFondoRow[])].sort(
        (a, b) => (a.created_at < b.created_at ? -1 : 1),
      );
      // Orden ascendente: el último de cada caja queda en el mapa.
      for (const c of filas) out.set(c.fondo_id, this.cierreDe(c));
      return out;
    } catch (err) {
      this.logger.warn(
        `Caja chica sin datos del cierre: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  private cierreDe(c: CambioFondoRow): {
    fecha: string;
    por_nombre: string | null;
    notas: string | null;
  } {
    return {
      fecha: c.fecha,
      por_nombre: nombreEmbed(c.creador),
      notas: c.notas ?? null,
    };
  }

  /** Cajas CERRADAS que el rol puede ver (best-effort: null si la lectura cae). */
  private async contarCajasCerradas(actorRol?: Rol): Promise<number | null> {
    try {
      const { data, error } = await this.supabase.service
        .from('caja_chica_fondo')
        .select('id, usuario:usuario!usuario_id(rol)')
        .eq('activo', false);
      if (error) throw new Error(error.message);
      return ((data ?? []) as unknown[]).filter((f) =>
        rolVeFondo(actorRol, f as FondoConDueno),
      ).length;
    } catch (err) {
      this.logger.warn(
        `Caja chica sin conteo de cajas cerradas: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  private async movsByFondos(
    fondoIds: string[],
  ): Promise<Map<string, CajaMov[]>> {
    const map = new Map<string, CajaMov[]>();
    if (fondoIds.length === 0) return map;
    const { data, error } = await this.supabase.service
      .from('caja_chica_movimiento')
      // fecha/created_at: para derivar la última reposición sin otra query.
      .select('fondo_id, tipo, monto, fecha, created_at')
      .in('fondo_id', fondoIds);
    if (error) throw new Error(error.message);
    for (const m of data ?? []) {
      const k = (m as { fondo_id: string }).fondo_id;
      if (!map.has(k)) map.set(k, []);
      map.get(k)!.push(m);
    }
    return map;
  }

  private async efectivoByUsuarios(
    usuarioIds: string[],
  ): Promise<Map<string, { monto: number | string; moneda: string }[]>> {
    const map = new Map<string, { monto: number | string; moneda: string }[]>();
    if (usuarioIds.length === 0) return map;
    // Invariante 93: con la migración, un EFECTIVO por pagar vigente no
    // cuenta en el saldo (se filtra en JS sobre lo ya leído).
    const conPorPagar = await porPagarDisponible(this.supabase.service);
    const { data, error } = await this.supabase.service
      .from('gasto')
      .select(
        `usuario_captura_id, monto, moneda${conPorPagar ? ', fecha_gasto, por_pagar, conciliado' : ''}`,
      )
      .eq('medio_pago', 'EFECTIVO')
      .in('usuario_captura_id', usuarioIds);
    if (error) throw new Error(error.message);
    const hoy = hoyCancun();
    for (const g of efectivoQueCuentaEnCaja(
      (data ?? []) as unknown as Array<
        Record<string, unknown> & {
          usuario_captura_id: string;
          monto: number | string;
          moneda: string;
        }
      >,
      hoy,
      conPorPagar,
    )) {
      const k = (g as { usuario_captura_id: string }).usuario_captura_id;
      if (!map.has(k)) map.set(k, []);
      map.get(k)!.push(g);
    }
    return map;
  }

  /**
   * CAJA DE DIRECCIÓN (6-nov-2026, invariante 122): Administración (ADMIN)
   * ni la ve ni la toca; el dueño del fondo decide (`usuario.rol`).
   */
  private assertFondoVisible(fondo: FondoConDueno, actorRol?: Rol): void {
    if (rolVeFondo(actorRol, fondo)) return;
    throw new ForbiddenException({
      message: MENSAJE_CAJA_SOLO_DIRECCION,
      error: CODIGO_CAJA_SOLO_DIRECCION,
    });
  }

  /**
   * CAJA PROPIA FONDEADA POR OTRA = SOLO CONSULTA (28-dic-2026, invariante
   * 157): quien abre SU caja no la mueve; la mueve quien se la fondea.
   * Dirección no tiene la veda. Las escrituras no la llaman directo: pasan
   * por `assertCajaLaMueve`, que la incluye.
   */
  private assertCajaNoEsPropia(
    fondo: unknown,
    actorId?: string | null,
    actorRol?: Rol,
  ): void {
    if (!cajaPropiaSoloConsulta(actorId, actorRol, fondo as FondoConOrigen)) {
      return;
    }
    throw new ForbiddenException({
      message: MENSAJE_CAJA_PROPIA_SOLO_CONSULTA,
      error: CODIGO_CAJA_PROPIA_SOLO_CONSULTA,
    });
  }

  /**
   * Dueño de una caja (quién fondea a las que cuelgan de ella). null = esa
   * caja no existe. Un fallo de lectura LANZA: quien llama decide si es una
   * escritura (no pasa) o una lectura (la llave no viaja).
   */
  private async duenoDeCaja(
    fondoId: string,
  ): Promise<{ usuario_id: string | null; nombre: string | null } | null> {
    const { data, error } = await this.supabase.service
      .from('caja_chica_fondo')
      .select('id, usuario_id, usuario:usuario!usuario_id(nombre)')
      .eq('id', fondoId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return null;
    const fila = data as { usuario_id?: unknown; usuario?: unknown };
    return {
      usuario_id: typeof fila.usuario_id === 'string' ? fila.usuario_id : null,
      nombre: nombreEmbed(fila.usuario),
    };
  }

  /**
   * QUIÉN MUEVE UNA CAJA (invariantes 157, 158 y 159). Va en TODA escritura
   * del fondo y de sus movimientos, justo después de `assertFondoVisible`:
   *  · la caja PROPIA fondeada por otra no la mueve su dueño (403
   *    `CAJA_PROPIA_SOLO_CONSULTA`);
   *  · una caja que NADIE fondea (la caja madre, una caja suelta) la mueven
   *    SOLO su dueño y Dirección (30-dic-2026; 403
   *    `CAJA_AJENA_SOLO_CONSULTA`);
   *  · una caja fondeada por otra la mueven SOLO quien la fondea (el dueño
   *    de la caja madre) y Dirección (30-dic-2026; 403
   *    `CAJA_FONDEADA_SOLO_CONSULTA`).
   * A la caja madre solo se le lee el dueño cuando de eso depende la
   * respuesta.
   */
  private async assertCajaLaMueve(
    fondo: unknown,
    actorId?: string | null,
    actorRol?: Rol,
  ): Promise<void> {
    this.assertCajaNoEsPropia(fondo, actorId, actorRol);
    const f = fondo as FondoConOrigen;
    if (cajaAjenaSoloConsulta(actorId, actorRol, f)) {
      const dueno = (fondo as FondoConDueno & { usuario?: unknown }).usuario;
      throw new ForbiddenException({
        message: mensajeCajaAjenaSoloConsulta(
          nombreEmbed(dueno),
          rolMueveCajas((dueno as { rol?: string | null } | null)?.rol),
        ),
        error: CODIGO_CAJA_AJENA_SOLO_CONSULTA,
      });
    }
    if (!cajaFondeadaSoloConsulta(actorId, actorRol, f, null)) return;
    const madre = await this.duenoDeCaja(f.fondo_origen_id as string);
    if (!cajaFondeadaSoloConsulta(actorId, actorRol, f, madre?.usuario_id)) {
      return;
    }
    throw new ForbiddenException({
      message: mensajeCajaFondeadaSoloConsulta(madre?.nombre),
      error: CODIGO_CAJA_FONDEADA_SOLO_CONSULTA,
    });
  }

  /**
   * LECTURA: ¿quien pregunta tiene esta caja en solo consulta? La MISMA
   * decisión de `assertCajaLaMueve`. `undefined` = no se pudo leer a la caja
   * madre (warn): no se afirma nada y la llave no viaja.
   */
  private async soloConsultaDe(
    fondo: unknown,
    actorId: string,
    actorRol?: Rol,
  ): Promise<boolean | undefined> {
    const f = fondo as FondoConOrigen;
    if (cajaPropiaSoloConsulta(actorId, actorRol, f)) return true;
    if (cajaAjenaSoloConsulta(actorId, actorRol, f)) return true;
    if (!cajaFondeadaSoloConsulta(actorId, actorRol, f, null)) return false;
    try {
      const madre = await this.duenoDeCaja(f.fondo_origen_id as string);
      return cajaFondeadaSoloConsulta(actorId, actorRol, f, madre?.usuario_id);
    } catch (err) {
      this.logger.warn(
        `Caja chica sin «quién la mueve»: ${err instanceof Error ? err.message : String(err)}`,
      );
      return undefined;
    }
  }

  /**
   * LECTURA EN LOTE (lista): dueño de cada caja MADRE de la página. Sale de
   * las filas ya leídas; solo se consulta de más por las madres que no
   * vinieron (otra página, o cerradas) y solo si de eso depende la respuesta
   * de alguna fila. `completo: false` = esa lectura cayó (warn).
   */
  private async duenosDeMadres(
    leidas: unknown[],
    filas: unknown[],
    actorId?: string,
    actorRol?: Rol,
  ): Promise<{ duenos: Map<string, string | null>; completo: boolean }> {
    const duenos = new Map<string, string | null>();
    for (const f of leidas as Array<{ id?: unknown; usuario_id?: unknown }>) {
      if (typeof f.id !== 'string') continue;
      duenos.set(f.id, typeof f.usuario_id === 'string' ? f.usuario_id : null);
    }
    const faltan = [
      ...new Set(
        (filas as FondoConOrigen[])
          .filter((f) => cajaFondeadaSoloConsulta(actorId, actorRol, f, null))
          .map((f) => f.fondo_origen_id as string)
          .filter((id) => !duenos.has(id)),
      ),
    ];
    if (faltan.length === 0) return { duenos, completo: true };
    try {
      const { data, error } = await this.supabase.service
        .from('caja_chica_fondo')
        .select('id, usuario_id')
        .in('id', faltan);
      if (error) throw new Error(error.message);
      for (const f of (data ?? []) as Array<{
        id: string;
        usuario_id?: unknown;
      }>) {
        duenos.set(
          f.id,
          typeof f.usuario_id === 'string' ? f.usuario_id : null,
        );
      }
      return { duenos, completo: true };
    } catch (err) {
      this.logger.warn(
        `Caja chica sin «quién la mueve» en la lista: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { duenos, completo: false };
    }
  }

  /** `caja_solo_consulta` de una fila de la lista, con las madres ya leídas. */
  private llaveSoloConsulta(
    fondo: unknown,
    madres: { duenos: Map<string, string | null>; completo: boolean },
    actorId?: string,
    actorRol?: Rol,
  ): { caja_solo_consulta?: boolean } {
    if (!actorId) return {};
    const f = fondo as FondoConOrigen;
    const origen = f.fondo_origen_id ?? null;
    // La madre no vino y su lectura cayó: de esta fila no se afirma nada,
    // salvo que la respuesta no dependa de ella.
    if (
      origen != null &&
      !madres.duenos.has(origen) &&
      !madres.completo &&
      !cajaPropiaSoloConsulta(actorId, actorRol, f) &&
      cajaFondeadaSoloConsulta(actorId, actorRol, f, null)
    ) {
      return {};
    }
    return {
      caja_solo_consulta: cajaSoloConsulta(
        actorId,
        actorRol,
        f,
        origen != null ? madres.duenos.get(origen) : null,
      ),
    };
  }

  /** Misma veda a partir del id del fondo; solo lee de más para Administración. */
  private async assertFondoIdVisible(
    fondoId: string,
    actorRol?: Rol,
  ): Promise<void> {
    if (!esAdministracion(actorRol)) return;
    this.assertFondoVisible(
      (await this.findFondo(fondoId)) as unknown as FondoConDueno,
      actorRol,
    );
  }

  /** ¿Este actor mueve la caja? `assertCajaLaMueve` como pregunta. */
  private async mueveLaCaja(
    fondo: unknown,
    actorId?: string | null,
    actorRol?: Rol,
  ): Promise<boolean> {
    try {
      await this.assertCajaLaMueve(fondo, actorId, actorRol);
      return true;
    } catch (err) {
      if (err instanceof ForbiddenException) return false;
      throw err;
    }
  }

  /**
   * «COLGARLA DE TU CAJA» (invariante 159), la única salida de la veda de
   * una caja que nadie fondea: quien mueve la caja DESTINO puede ponerle ese
   * destino como `fondo_origen_id` a una caja suelta que no es suya, siempre
   * que el guardado no traiga NADA más (solo el vínculo y, si acaso,
   * `retroactivo`). Así la dueña de la caja madre da de alta la caja de un
   * colaborador y la pasa a fondearse de la suya sin pedir a Dirección; desde
   * ese momento la mueve por la invariante 158. No abre nada más: ni monto,
   * ni notas, ni cierre en el mismo guardado, ni colgarla de una caja que el
   * actor no mueve (tampoco de la de Dirección: invariante 122).
   */
  private async esColgarDeSuCaja(
    fondo: unknown,
    dto: UpdateFondoDto,
    actorId?: string | null,
    actorRol?: Rol,
  ): Promise<boolean> {
    const destino = dto.fondo_origen_id;
    if (typeof destino !== 'string') return false;
    const traeAlgoMas = Object.entries(dto).some(
      ([llave, valor]) =>
        valor !== undefined &&
        llave !== 'fondo_origen_id' &&
        llave !== 'retroactivo',
    );
    if (traeAlgoMas) return false;
    if (!cajaAjenaSoloConsulta(actorId, actorRol, fondo as FondoConOrigen)) {
      return false;
    }
    if (destino === (fondo as { id?: unknown }).id) return false;
    const madre = await this.findFondo(destino);
    if (!rolVeFondo(actorRol, madre as unknown as FondoConDueno)) return false;
    return this.mueveLaCaja(madre, actorId, actorRol);
  }

  /**
   * COLGAR UNA CAJA DE OTRA TAMBIÉN MUEVE LA CAJA DESTINO (invariante 159):
   * el vínculo cambia las cuentas de la caja que fondea y, con
   * `retroactivo`, le escribe los espejos de lo ya repuesto. Por eso un
   * vínculo NUEVO solo lo pone quien mueve la caja destino (o Dirección):
   * nadie cuelga una caja de la caja madre de otra persona, ni la suya.
   * Repetir el vínculo que ya tiene (para volver a pasar el retroactivo) no
   * pregunta por el destino: lo decide quien ya mueve la caja. La caja de
   * Dirección como destino responde lo mismo que al leerla (invariante 122).
   */
  private async assertMueveCajaDestino(
    fondo: unknown,
    destinoId: string,
    actorId?: string | null,
    actorRol?: Rol,
  ): Promise<void> {
    if (!actorRol || esDireccion(actorRol)) return;
    const f = fondo as { id?: unknown; fondo_origen_id?: unknown };
    // Sin cambio de vínculo, o contra sí misma (400 de `validarVinculo`).
    if (destinoId === f.fondo_origen_id || destinoId === f.id) return;
    const destino = await this.findFondo(destinoId);
    this.assertFondoVisible(destino as unknown as FondoConDueno, actorRol);
    if (await this.mueveLaCaja(destino, actorId, actorRol)) return;
    throw new ForbiddenException({
      message: mensajeCajaDestinoSoloConsulta(
        nombreEmbed((destino as { usuario?: unknown }).usuario),
      ),
      error: CODIGO_CAJA_DESTINO_SOLO_CONSULTA,
    });
  }

  /**
   * ESCRITURAS: las vedas (invariantes 122, 157, 158 y 159) a partir del id
   * del fondo. Ninguna aplica a Dirección, que no paga la lectura. `dto` solo
   * lo pasa el PATCH del fondo: decide si el guardado es «colgarla de tu
   * caja», la única escritura que alguien hace sobre una caja suelta ajena.
   */
  private async assertFondoIdGestionable(
    fondoId: string,
    actorId?: string | null,
    actorRol?: Rol,
    dto?: UpdateFondoDto,
  ): Promise<void> {
    if (esDireccion(actorRol)) return;
    const fondo = await this.findFondo(fondoId);
    this.assertFondoVisible(fondo as unknown as FondoConDueno, actorRol);
    if (dto && (await this.esColgarDeSuCaja(fondo, dto, actorId, actorRol))) {
      return;
    }
    await this.assertCajaLaMueve(fondo, actorId, actorRol);
    if (typeof dto?.fondo_origen_id === 'string') {
      await this.assertMueveCajaDestino(
        fondo,
        dto.fondo_origen_id,
        actorId,
        actorRol,
      );
    }
  }

  async findFondo(id: string) {
    const { data, error } = await this.supabase.service
      .from('caja_chica_fondo')
      .select(FONDO_COLS)
      .eq('id', id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw new NotFoundException(`Fondo ${id} not found`);
    return data;
  }

  /**
   * Libro del fondo: movimientos de caja (con nombres de quien registró y
   * autorizó) + gastos en EFECTIVO del dueño en la moneda del fondo,
   * unificados y con saldo corrido ASC (`historialConSaldo`, fuente única).
   * Lo usan el detalle del panel y el historial del piloto en la app: mismo
   * libro, misma cifra por fila.
   */
  private async cargarLibro(fondo: FondoRow): Promise<{
    movs: Record<string, unknown>[];
    efectivo: { monto: number | string }[];
    historial: EntradaConSaldo<EntradaLibro>[];
    /**
     * EFECTIVO por pagar vigente de la moneda del fondo (invariante 93):
     * FUERA del libro. null = sin la migración (la llave no viaja).
     */
    porPagar: { lista: GastoPorPagarCaja[]; total: number } | null;
    /** Bitácora del fondo (cambios de monto, cierres y reaperturas). */
    cambios: CambioFondoRow[];
  }> {
    const conPorPagar = await porPagarDisponible(this.supabase.service);
    const [movsRes, gastosRes, cambiosRes] = await Promise.all([
      this.supabase.service
        .from('caja_chica_movimiento')
        .select(
          // `cambio(motivo)`: el AJUSTE de un cambio de fondo o de un cierre
          // dice de cuál de los dos nació (el del espejo es de OTRA caja).
          `${MOV_COLS}, autorizado:usuario!autorizado_por(nombre), registrado:usuario!registrado_por(nombre), cambio:caja_chica_fondo_cambio!cambio_fondo_id(motivo)`,
        )
        .eq('fondo_id', fondo.id),
      this.supabase.service
        .from('gasto')
        // vuelo:vuelo_id(folio) — el historial enlaza al vuelo del gasto: la
        // oficina audita "¿de qué vuelo salió este efectivo?" sin buscarlo.
        // `created_at`: desempate dentro del día (orden de captura).
        .select(
          `id, monto, moneda, fecha_gasto, categoria, lugar, notas, vuelo_id, created_at, vuelo:vuelo_id(folio)${colsPorPagar(conPorPagar)}`,
        )
        .eq('medio_pago', 'EFECTIVO')
        .eq('usuario_captura_id', fondo.usuario_id),
      // BITÁCORA DEL FONDO (23-dic-2026, invariante 155): los cambios de
      // monto entran al libro como renglones para que cada fila use el fondo
      // que estaba vigente.
      this.supabase.service
        .from('caja_chica_fondo_cambio')
        .select(`${CAMBIO_COLS}, creador:usuario!created_by(nombre)`)
        .eq('fondo_id', fondo.id),
    ]);
    // El saldo es dinero: nunca calcularlo con datos parciales.
    if (movsRes.error) throw new Error(movsRes.error.message);
    if (gastosRes.error) throw new Error(gastosRes.error.message);
    // Lo por reponer de cada renglón depende de la bitácora: sin ella no se
    // afirma nada.
    if (cambiosRes.error) throw new Error(cambiosRes.error.message);
    const cambios = (cambiosRes.data ?? []) as unknown as CambioFondoRow[];
    const movs = (movsRes.data ?? []) as Record<string, unknown>[];
    const deLaMoneda = (
      (gastosRes.data ?? []) as unknown as Record<string, unknown>[]
    ).filter((g) => g.moneda === fondo.moneda);
    // GASTOS POR PAGAR (invariante 93): el vigente (estado ≠ PAGADO) NO es
    // del libro; sin por pagar, el libro es byte a byte el de siempre.
    const hoy = hoyCancun();
    const efectivo = efectivoQueCuentaEnCaja(deLaMoneda, hoy, conPorPagar);
    const porPagar = conPorPagar
      ? listaPorPagarCaja(
          efectivoPorPagarDeCaja(deLaMoneda, hoy, conPorPagar),
          hoy,
        )
      : null;
    const duenoNombre = nombreEmbed(fondo.usuario);

    const entradas: EntradaLibro[] = [
      ...movs.map((m): EntradaLibro => {
        const mm = m as {
          id: string;
          tipo: string;
          monto: number | string;
          moneda: string;
          fecha: string;
          created_at: string;
          notas: string | null;
          referencia: string | null;
          autorizado?: unknown;
          registrado?: unknown;
          espejo_de_id?: string | null;
          cambio_fondo_id?: string | null;
          cambio?: unknown;
        };
        const efecto = efectoMovimientoCaja(mm);
        const cambioFondoId = mm.cambio_fondo_id ?? null;
        return {
          id: mm.id,
          fecha: mm.fecha,
          origen: 'caja',
          tipo: mm.tipo,
          monto: efecto,
          moneda: mm.moneda,
          descripcion: mm.notas ?? mm.referencia ?? null,
          notas: mm.notas ?? null,
          referencia: mm.referencia ?? null,
          categoria: null,
          lugar: null,
          vuelo_id: null,
          vuelo_folio: null,
          created_at: mm.created_at,
          registrado_por_nombre: nombreEmbed(mm.registrado),
          autorizado_por_nombre: nombreEmbed(mm.autorizado),
          etiqueta: cambioFondoId
            ? etiquetaAjusteDeFondo(
                unwrapEmbed<{ motivo?: string }>(mm.cambio)?.motivo ??
                  cambios.find((c) => c.id === cambioFondoId)?.motivo,
                efecto,
                mm.espejo_de_id != null,
              )
            : null,
          cambio_fondo_id: cambioFondoId,
        };
      }),
      ...efectivo.map((g): EntradaLibro => {
        const gg = g as {
          id: string;
          fecha_gasto: string;
          categoria: string;
          lugar: string | null;
          notas: string | null;
          monto: number | string;
          moneda: string;
          vuelo_id: string | null;
          created_at: string | null;
          vuelo: unknown;
        };
        const vuelo = unwrapEmbed<{ folio?: number }>(gg.vuelo);
        return {
          id: gg.id,
          fecha: gg.fecha_gasto,
          origen: 'gasto',
          tipo: TIPO_GASTO_CAJA,
          monto: -Number(gg.monto),
          moneda: gg.moneda,
          descripcion: gg.notas ?? etiquetaCategoriaGasto(gg.categoria),
          notas: gg.notas ?? null,
          referencia: null,
          categoria: gg.categoria ?? null,
          lugar: gg.lugar ?? null,
          vuelo_id: gg.vuelo_id ?? null,
          vuelo_folio: vuelo?.folio ?? null,
          created_at: gg.created_at ?? gg.fecha_gasto,
          registrado_por_nombre: duenoNombre,
          autorizado_por_nombre: null,
          etiqueta: null,
          cambio_fondo_id: null,
          // Invariante 93 (con la migración): en el libro siempre PAGADO.
          ...(conPorPagar
            ? {
                por_pagar: g.por_pagar === true,
                estado_pago: estadoPagoGasto(g, hoy),
              }
            : {}),
        };
      }),
      // CAMBIOS DEL MONTO DEL FONDO: un renglón por cambio, sin efectivo
      // (monto 0). El cierre y la reapertura no son renglones del libro.
      ...cambios
        .filter((c) => c.motivo === MOTIVO_CAMBIO_MONTO)
        .map((c): EntradaLibro => {
          const nota = (c.notas ?? '').split('\n')[0].trim();
          return {
            id: c.id,
            fecha: c.fecha,
            origen: 'fondo',
            tipo: TIPO_CAMBIO_FONDO,
            monto: 0,
            moneda: fondo.moneda,
            descripcion: [
              textoCambioFondo(c.monto_anterior, c.monto_nuevo),
              nota,
            ]
              .filter(Boolean)
              .join(' · '),
            notas: c.notas ?? null,
            referencia: null,
            categoria: null,
            lugar: null,
            vuelo_id: null,
            vuelo_folio: null,
            created_at: c.created_at,
            registrado_por_nombre: nombreEmbed(c.creador),
            autorizado_por_nombre: null,
            etiqueta: etiquetaCambioFondo({
              fondo_anterior: c.monto_anterior,
              fondo_nuevo: c.monto_nuevo,
            }),
            cambio_fondo_id: c.id,
            fondo_anterior: c.monto_anterior,
            fondo_nuevo: c.monto_nuevo,
          };
        }),
    ];

    const historial = historialConSaldo(entradas, {
      esAcumulada: fondo.es_acumulada === true,
      montoFondo: fondo.monto_fondo ?? null,
    });
    return {
      movs,
      efectivo: efectivo as { monto: number | string }[],
      historial,
      porPagar,
      cambios,
    };
  }

  /** Detalle con historial unificado (movimientos + gastos efectivo) y saldo corrido. */
  async getFondoDetail(id: string, actorRol?: Rol, actorId?: string) {
    const fondo = (await this.findFondo(id)) as FondoRow;
    this.assertFondoVisible(fondo as unknown as FondoConDueno, actorRol);
    const { movs, efectivo, historial, porPagar, cambios } =
      await this.cargarLibro(fondo);
    const ultimo = historial[historial.length - 1];
    const esAcumulada = fondo.es_acumulada === true;
    const [balances, repuestoA, cajasFondeadas, soloConsulta] =
      await Promise.all([
        this.balancesDeGastos(
          historial.filter((e) => e.origen === 'gasto').map((e) => e.id),
        ),
        this.repuestoADeEspejos(movs),
        this.cajasFondeadas(fondo.id),
        actorId
          ? this.soloConsultaDe(fondo, actorId, actorRol)
          : Promise.resolve(undefined),
      ]);
    // Caja MADRE: lo que cambió el fondo de las cajas que fondea (cierres,
    // reaperturas, cambios de monto) ancla su efectivo esperado. null = la
    // lectura cayó ⇒ el resumen no afirma nada.
    const eventosHijas =
      cajasFondeadas && cajasFondeadas.length > 0
        ? await this.eventosDeHijas(fondo.id)
        : [];
    // Caja CERRADA: cuándo y quién la cerró (último CIERRE de su bitácora).
    const ultimoCierre = [...cambios]
      .filter((c) => c.motivo === MOTIVO_CIERRE)
      .sort((a, b) => (a.created_at < b.created_at ? -1 : 1))
      .pop();
    // Ids de los ESPEJOS (entregas a las cajas que fondea), para el resumen.
    const espejos = new Set(
      movs.filter((m) => m.espejo_de_id != null).map((m) => m.id as string),
    );

    return {
      ...fondo,
      // MISMO valor y signo que `listFondos` y `/caja-chica/me` (`saldoCaja`):
      // en caja ACUMULADA es positivo = por reponer (la card "Por reponer"
      // del panel lo pinta en ámbar cuando > 0). Antes salía el saldo CRUDO
      // del libro (negativo) y la lista decía +250 mientras el detalle decía
      // −250 para el mismo fondo (revisión adversarial 5-sep).
      saldo: saldoCaja(movs as CajaMov[], efectivo, esAcumulada),
      // Saldo crudo del libro (mismo signo que la columna Saldo del historial).
      saldo_libro: ultimo?.saldo ?? 0,
      movimientos: movs,
      // Shape del panel (`HistorialEntry`); `por_reponer` es ADITIVO (5-sep).
      historial: historial
        .map((e) => ({
          id: e.id,
          fecha: e.fecha,
          origen: e.origen,
          tipo: e.tipo,
          monto: e.monto,
          descripcion: e.descripcion,
          created_at: e.created_at,
          vuelo_id: e.vuelo_id,
          vuelo_folio: e.vuelo_folio,
          saldo: e.saldo,
          por_reponer: e.por_reponer,
          // ADITIVOS (23-dic-2026, invariante 155): el nombre a mostrar del
          // renglón «Aumento de fondo» y del AJUSTE que nació de un cambio
          // de fondo o de un cierre; en el renglón del cambio, de cuánto a
          // cuánto; en el AJUSTE, la marca (su monto no se corrige a mano).
          ...(e.etiqueta ? { etiqueta: e.etiqueta } : {}),
          ...(e.origen === 'fondo'
            ? {
                fondo_anterior: montoFondoDe(e.fondo_anterior),
                fondo_nuevo: montoFondoDe(e.fondo_nuevo),
              }
            : {}),
          ...(e.origen === 'caja' && e.cambio_fondo_id
            ? { cambio_fondo_id: e.cambio_fondo_id }
            : {}),
          // ADITIVO (19-oct-2026, invariante 93), solo gastos y solo con la
          // migración: en el libro un gasto siempre está PAGADO.
          ...(e.origen === 'gasto' && e.estado_pago
            ? { por_pagar: e.por_pagar === true, estado_pago: e.estado_pago }
            : {}),
          // ADITIVO (15-oct-2026, invariante 82), SIEMPRE la última llave y
          // solo en los GASTOS: en qué libro y en qué mes vive (enlaces «Ver
          // en balance…» del panel). Sin la llave = lectura caída o gasto
          // que no volvió; null = no vive en ningún libro.
          ...(e.origen === 'gasto' && balances?.has(e.id)
            ? { balance: balances.get(e.id) ?? null }
            : {}),
          // ADITIVO (15-oct-2026, invariante 83), solo en los ESPEJOS (caja
          // madre): a quién se le repuso. Sin la llave = no es espejo o la
          // lectura cayó; null = la reposición/caja de origen ya no se leyó.
          ...(e.origen === 'caja' && repuestoA?.has(e.id)
            ? { repuesto_a: repuestoA.get(e.id) ?? null }
            : {}),
        }))
        .reverse(),
      ultima_reposicion: this.ultimaReposicion(movs as CajaMov[]),
      // ADITIVO (19-oct-2026, invariante 93), solo con la migración: los
      // EFECTIVO por pagar (aún no salen de la caja; FUERA del libro y del
      // saldo) y su total en la moneda del fondo.
      ...(porPagar
        ? { por_pagar: porPagar.lista, por_pagar_total: porPagar.total }
        : {}),
      // ADITIVO (27-oct-2026, fondo consolidado de la caja MADRE): solo
      // cuando fondea a alguien. null = la lectura de las hijas cayó (no se
      // afirma nada); sin hijas, la llave no viaja. Se suma de los libros
      // que ya están cargados (`resumenCajaMadre`, PURO): cero fórmulas
      // nuevas de dinero.
      ...(cajasFondeadas === null || eventosHijas === null
        ? { resumen_madre: null }
        : cajasFondeadas.length > 0
          ? {
              resumen_madre: resumenCajaMadre({
                montoFondo: fondo.monto_fondo,
                historial,
                esEspejo: (id) => espejos.has(id),
                hijas: cajasFondeadas,
                eventosHijas,
              }),
            }
          : {}),
      // ADITIVO (23-dic-2026, invariante 155), solo en una caja CERRADA:
      // cuándo y quién la cerró. null = se cerró antes de que existiera la
      // bitácora.
      ...((fondo as { activo?: unknown }).activo === false
        ? { cierre: ultimoCierre ? this.cierreDe(ultimoCierre) : null }
        : {}),
      // ADITIVO (15-oct-2026, invariante 83): cajas ACTIVAS que esta caja
      // fondea, con su por reponer. [] = no fondea ninguna; null = la lectura
      // cayó (jamás un [] falso). ADITIVO por caja (30-dic-2026, invariante
      // 158): `caja_solo_consulta` = quien pregunta NO mueve esa caja (la
      // fondea ESTA: la mueven el dueño de esta caja y Dirección). Sin saber
      // quién pregunta, la llave no viaja.
      cajas_fondeadas:
        cajasFondeadas && actorId
          ? cajasFondeadas.map((c) => ({
              ...c,
              caja_solo_consulta: cajaSoloConsulta(
                actorId,
                actorRol,
                { usuario_id: c.usuario_id, fondo_origen_id: fondo.id },
                fondo.usuario_id,
              ),
            }))
          : cajasFondeadas,
      // ADITIVO (28-dic-2026, invariante 157): ¿quien pregunta tiene esta
      // caja en solo consulta (es la suya y la fondea otra)? Es la MISMA
      // regla que rechaza sus escrituras con 403 `CAJA_PROPIA_SOLO_CONSULTA`;
      // el panel la lee de aquí. Sin la llave = no se supo quién pregunta.
      ...(actorId
        ? {
            caja_propia_solo_consulta: cajaPropiaSoloConsulta(
              actorId,
              actorRol,
              fondo,
            ),
          }
        : {}),
      // ADITIVO (30-dic-2026, invariante 158): ¿quien pregunta NO mueve esta
      // caja? La suya fondeada por otra, o una fondeada por una caja que no
      // es la suya (la mueven quien la fondea y Dirección). Es la MISMA
      // decisión que rechaza las escrituras con 403. Sin la llave = no se
      // supo quién pregunta o no se pudo leer a la caja madre.
      ...(soloConsulta !== undefined
        ? { caja_solo_consulta: soloConsulta }
        : {}),
    };
  }

  /**
   * Bitácora de las cajas que ESTA caja fondeaba cuando pasó cada evento
   * (`fondo_origen_id` del renglón, no el vínculo de hoy). BEST-EFFORT: si la
   * lectura falla ⇒ null (warn); nunca lanza.
   */
  private async eventosDeHijas(
    fondoId: string,
  ): Promise<EventoFondoMadre[] | null> {
    try {
      const { data, error } = await this.supabase.service
        .from('caja_chica_fondo_cambio')
        .select('motivo, fecha, created_at, monto_anterior, monto_nuevo')
        .eq('fondo_origen_id', fondoId);
      if (error) throw new Error(error.message);
      return data ?? [];
    } catch (err) {
      this.logger.warn(
        `Caja chica sin la bitácora de las cajas que fondea: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  /**
   * «A quién se repuso» de cada ESPEJO del libro (invariante 83): espejo →
   * REPOSICIÓN de origen (`espejo_de_id`) → su caja → dueño (nombre VIVO).
   * DOS lecturas en lote (≤ 150 ids por `in`). Devuelve el mapa id del
   * espejo → `RepuestoA | null` (null = origen o caja que no volvió).
   * BEST-EFFORT: si una lectura falla, null (warn) y NINGUNA entrada lleva la
   * llave; nunca lanza ni toca el libro. Sin espejos ⇒ mapa vacío sin leer.
   */
  private async repuestoADeEspejos(
    movs: Record<string, unknown>[],
  ): Promise<Map<string, RepuestoA | null> | null> {
    const espejos = movs
      .filter((m) => typeof m.espejo_de_id === 'string' && m.espejo_de_id)
      .map((m) => ({
        id: m.id as string,
        origenId: m.espejo_de_id as string,
      }));
    const out = new Map<string, RepuestoA | null>();
    if (espejos.length === 0) return out;
    try {
      const origenIds = [...new Set(espejos.map((e) => e.origenId))];
      const fondoDeOrigen = new Map<string, string>();
      for (let i = 0; i < origenIds.length; i += LOTE_ESPEJOS) {
        const { data, error } = await this.supabase.service
          .from('caja_chica_movimiento')
          .select('id, fondo_id')
          .in('id', origenIds.slice(i, i + LOTE_ESPEJOS));
        if (error) throw new Error(error.message);
        for (const r of (data ?? []) as Array<Record<string, unknown>>) {
          fondoDeOrigen.set(r.id as string, r.fondo_id as string);
        }
      }
      const fondoIds = [...new Set(fondoDeOrigen.values())];
      const cajas = new Map<string, RepuestoA>();
      for (let i = 0; i < fondoIds.length; i += LOTE_ESPEJOS) {
        const { data, error } = await this.supabase.service
          .from('caja_chica_fondo')
          .select('id, usuario_id, usuario:usuario!usuario_id(nombre)')
          .in('id', fondoIds.slice(i, i + LOTE_ESPEJOS));
        if (error) throw new Error(error.message);
        for (const r of (data ?? []) as Array<Record<string, unknown>>) {
          cajas.set(r.id as string, {
            fondo_id: r.id as string,
            usuario_id: r.usuario_id as string,
            nombre: nombreEmbed(r.usuario),
          });
        }
      }
      for (const e of espejos) {
        const fondoId = fondoDeOrigen.get(e.origenId);
        out.set(e.id, (fondoId && cajas.get(fondoId)) || null);
      }
      return out;
    } catch (err) {
      this.logger.warn(
        `Caja chica sin «a quién se repuso» en los espejos: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  /**
   * Cajas ACTIVAS que esta caja fondea (`caja_chica_fondo.fondo_origen_id` =
   * esta; el vínculo de las cajas vinculadas del 20-ago-2026), ordenadas por
   * nombre (es-MX), con `por_reponer` = la ÚLTIMA fila del libro de cada una
   * (`cargarLibro` → `historialConSaldo` → `porReponerCaja`; libro vacío ⇒
   * 0): la MISMA cifra que su tarjeta «Por reponer» del panel y su Excel de
   * lo pendiente — sin fórmula paralela. Libros en paralelo con tope
   * `TOPE_LIBROS_HIJAS`. BEST-EFFORT: si cualquier lectura falla ⇒ null
   * (warn), jamás un [] falso; nunca lanza.
   */
  private async cajasFondeadas(
    fondoId: string,
  ): Promise<CajaFondeada[] | null> {
    try {
      const { data, error } = await this.supabase.service
        .from('caja_chica_fondo')
        .select(FONDO_COLS)
        .eq('fondo_origen_id', fondoId)
        .eq('activo', true);
      if (error) throw new Error(error.message);
      const hijas = ((data ?? []) as FondoRow[]).filter(
        (h) => h.id !== fondoId,
      );
      const cajas = await mapConTope(
        hijas,
        TOPE_LIBROS_HIJAS,
        async (h): Promise<CajaFondeada> => {
          const { movs, historial } = await this.cargarLibro(h);
          const ultima = historial[historial.length - 1];
          return {
            fondo_id: h.id,
            usuario_id: h.usuario_id,
            nombre: nombreEmbed(h.usuario),
            moneda: h.moneda,
            activo: (h as { activo?: unknown }).activo === true,
            por_reponer: ultima ? ultima.por_reponer : 0,
            ultima_reposicion: this.ultimaReposicion(movs as CajaMov[]),
            // Fondo consolidado (27-oct-2026): del MISMO libro ya cargado.
            monto_fondo: montoFondoDe(h.monto_fondo),
            es_acumulada: h.es_acumulada === true,
            saldo_libro: ultima ? ultima.saldo : 0,
            gastos_pendientes: gastosPendientesDe(historial),
          };
        },
      );
      return cajas.sort((a, b) =>
        (a.nombre ?? '').localeCompare(b.nombre ?? '', 'es-MX', {
          sensitivity: 'base',
        }),
      );
    } catch (err) {
      this.logger.warn(
        `Caja chica sin «cajas que fondea»: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  /**
   * Ubicación en el balance de los gastos del historial (invariante 82): UNA
   * llamada en lote al lector COMPARTIDO con Conciliación
   * (`leerUbicacionBalance`, regla de la invariante 72). BEST-EFFORT: si la
   * lectura falla devuelve null (warn) y el detalle sale sin la llave; nunca
   * lanza ni toca el libro, el saldo ni el orden.
   */
  private async balancesDeGastos(
    gastoIds: string[],
  ): Promise<Map<string, BalanceDeGasto | null> | null> {
    if (gastoIds.length === 0) return null;
    try {
      return await leerUbicacionBalance(
        this.supabase.service,
        gastoIds,
        this.logger,
        'Caja chica',
        await inicioOficialDe(this.configuracion),
      );
    } catch (err) {
      this.logger.warn(
        `Caja chica sin enlaces al balance: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  /**
   * Personas a las que se les puede abrir fondo. La verdad es la tabla
   * `caja_chica_fondo` — NUNCA el flag `usuario.tiene_fondo_caja`: ese flag lo
   * podía marcar la oficina a mano al invitar/editar al usuario y dejaba a la
   * persona fuera del selector para siempre sin tener fondo (jul 2026: Luis
   * Cáceres y Abraham Zamora). Aquí además se corrige el flag desincronizado.
   */
  async listElegibles() {
    const [usuariosRes, fondosRes] = await Promise.all([
      this.supabase.service
        .from('usuario')
        .select('id, nombre, email, rol, estado, es_piloto, tiene_fondo_caja')
        .neq('estado', 'INACTIVO')
        .order('nombre'),
      this.supabase.service.from('caja_chica_fondo').select('usuario_id'),
    ]);
    if (usuariosRes.error) throw new Error(usuariosRes.error.message);
    if (fondosRes.error) throw new Error(fondosRes.error.message);

    const conFondo = new Set((fondosRes.data ?? []).map((f) => f.usuario_id));
    const usuarios = (usuariosRes.data ?? []) as Array<{
      id: string;
      tiene_fondo_caja: boolean;
    }>;
    const elegibles = usuarios.filter((u) => !conFondo.has(u.id));

    // Auto-reparación del flag: si dice que tiene fondo y no existe la fila, se
    // apaga (el usuario ya aparece en el selector aunque esta escritura falle).
    const fantasmas = elegibles
      .filter((u) => u.tiene_fondo_caja)
      .map((u) => u.id);
    if (fantasmas.length > 0) {
      await this.supabase.service
        .from('usuario')
        .update({ tiene_fondo_caja: false })
        .in('id', fantasmas);
    }

    return { data: elegibles.map((u) => ({ ...u, tiene_fondo_caja: false })) };
  }

  async createFondo(dto: CreateFondoDto, userId: string, actorRol?: Rol) {
    const { data, error } = await this.supabase.service
      .from('caja_chica_fondo')
      .insert({
        usuario_id: dto.usuario_id,
        moneda: dto.moneda ?? 'MXN',
        es_acumulada: dto.es_acumulada ?? false,
        monto_fondo: dto.monto_fondo,
        notas: dto.notas,
        created_by: userId,
        updated_by: userId,
      })
      .select(FONDO_COLS)
      .maybeSingle();
    if (error) {
      // Ya existe fila para esa persona. Si el fondo estaba CERRADO se
      // reabre (crear otro es imposible por el unique y el selector lo
      // ofrecería en un bucle sin salida); si está activo, error claro.
      if (error.code === '23505') {
        const { data: existente } = await this.supabase.service
          .from('caja_chica_fondo')
          .select(FONDO_COLS)
          .eq('usuario_id', dto.usuario_id)
          .maybeSingle();
        const fondo = existente as { id: string; activo: boolean } | null;
        if (fondo && !fondo.activo) {
          // Con el rol de quien lo pide: reabrir pasa por las mismas vedas
          // que cualquier otra escritura del fondo (invariantes 122 y 157).
          return this.updateFondo(
            fondo.id,
            { activo: true, notas: dto.notas },
            userId,
            actorRol,
          );
        }
        throw new BadRequestException(
          'Esa persona ya tiene un fondo de caja chica.',
        );
      }
      if (error.code === '23503')
        throw new BadRequestException('Usuario no encontrado.');
      throw new Error(error.message);
    }
    await this.supabase.service
      .from('usuario')
      .update({ tiene_fondo_caja: true })
      .eq('id', dto.usuario_id);
    return data!;
  }

  async updateFondo(
    id: string,
    dto: UpdateFondoDto,
    userId: string,
    actorRol?: Rol,
  ) {
    await this.assertFondoIdGestionable(id, userId, actorRol, dto);
    if (Object.keys(dto).length === 0) return this.findFondo(id);
    // CAJAS VINCULADAS (20-ago-2026): validar el vínculo ANTES de escribir.
    // `retroactivo` es una instrucción, no una columna — se separa del patch.
    // EL MONTO Y EL ESTADO PASAN POR LA BITÁCORA (23-dic-2026, invariante
    // 155): `activo` y `monto_fondo` tampoco van en el patch directo; los
    // aplican `reabrirFondo` / `cambiarMontoFondo` / `cerrarFondo` más abajo,
    // con sus candados y su renglón en `caja_chica_fondo_cambio`.
    const { retroactivo, activo, monto_fondo: montoNuevo, ...patch } = dto;
    if (dto.fondo_origen_id != null) {
      await this.validarVinculo(id, dto.fondo_origen_id);
    }
    // Con vínculos vivos, ni cerrar la madre ni cambiar monedas: los espejos
    // copiarían montos crudos a otra denominación o caerían en una caja
    // invisible (hallazgos adversariales 20-ago).
    if (dto.activo === false || dto.moneda !== undefined) {
      const { data: hijas, error: hijasErr } = await this.supabase.service
        .from('caja_chica_fondo')
        .select('id')
        .eq('fondo_origen_id', id)
        .limit(1);
      if (hijasErr) throw new Error(hijasErr.message);
      const esMadre = (hijas ?? []).length > 0;
      if (dto.activo === false && esMadre) {
        throw new BadRequestException(
          'Esta caja fondea otras cajas: quita esos vínculos (Usuarios) antes de cerrarla.',
        );
      }
      if (dto.moneda !== undefined) {
        const actual = (await this.findFondo(id)) as {
          moneda: string;
          fondo_origen_id?: string | null;
        };
        if (
          dto.moneda !== actual.moneda &&
          (esMadre || actual.fondo_origen_id)
        ) {
          throw new BadRequestException(
            'Esta caja está vinculada (fondea o es fondeada): quita el vínculo antes de cambiar la moneda.',
          );
        }
      }
    }
    let data: unknown;
    if (Object.keys(patch).length > 0) {
      const res = await this.supabase.service
        .from('caja_chica_fondo')
        .update({ ...patch, updated_by: userId })
        .eq('id', id)
        .select(FONDO_COLS)
        .maybeSingle();
      if (res.error) throw new Error(res.error.message);
      if (!res.data) throw new NotFoundException(`Fondo ${id} not found`);
      data = res.data;
    } else {
      data = await this.findFondo(id);
    }
    if (dto.fondo_origen_id != null && retroactivo === true) {
      await this.crearEspejosRetroactivos(id, dto.fondo_origen_id, userId);
    }
    const estaba = (data as { activo?: unknown }).activo === true;
    if (activo === true && !estaba) {
      data = await this.reabrirFondo(id, {}, userId, actorRol, YA_REVISADO);
    }
    if (
      montoNuevo !== undefined &&
      montoFondoDe((data as FondoRow).monto_fondo) !== round2(montoNuevo)
    ) {
      data = await this.cambiarMontoFondo(
        id,
        { monto_fondo: montoNuevo },
        userId,
        actorRol,
        YA_REVISADO,
      );
    }
    if (activo === false && estaba) {
      data = await this.cerrarFondo(id, {}, userId, actorRol, YA_REVISADO);
    }
    return data;
  }

  // ===== Bitácora del fondo: cambio de monto, cierre y reapertura =====
  //
  // 23-dic-2026 (invariante 155). Tres acciones con nombre, cada una con su
  // renglón en `caja_chica_fondo_cambio`:
  //  · CAMBIO_MONTO: de cuánto a cuánto. Si se entregó (o devolvió) la
  //    diferencia, va como un AJUSTE marcado con `cambio_fondo_id` y su
  //    espejo en la caja madre: el aumento NO se mezcla con el reembolso de
  //    gastos.
  //  · CIERRE: la persona ya no maneja caja. El efectivo que conserva se
  //    devuelve (AJUSTE marcado + espejo en la madre) o queda como saldo de
  //    la caja cerrada; a quien se le debe, primero se le repone.
  //  · REAPERTURA.
  // Nada es transaccional (PostgREST): cada paso compensa lo anterior.

  /** 409 `CAJA_CERRADA` si la caja está cerrada. */
  private assertCajaAbierta(fondo: unknown): void {
    if ((fondo as { activo?: unknown }).activo !== false) return;
    throw new ConflictException({
      message:
        'Esta caja está cerrada: reábrela (Caja chica → Ver cajas cerradas) para moverla.',
      error: CODIGO_CAJA_CERRADA,
    });
  }

  /** La caja madre tiene que estar abierta para recibir o entregar efectivo. */
  private async assertMadreAbierta(origenId: string): Promise<void> {
    const madre = (await this.findFondo(origenId)) as { activo?: unknown };
    if (madre.activo === true) return;
    throw new ConflictException({
      message:
        'La caja que fondea a esta está cerrada: reábrela o quita el vínculo (Usuarios) antes de continuar.',
      error: 'CAJA_MADRE_CERRADA',
    });
  }

  /** Día (YYYY-MM-DD) de un cambio: hoy en Cancún si no viene; nunca futuro. */
  private fechaDeCambio(fecha?: string): string {
    const hoy = hoyCancun();
    const dia = (fecha || hoy).slice(0, 10);
    if (dia > hoy) {
      throw new BadRequestException('La fecha no puede ser posterior a hoy.');
    }
    return dia;
  }

  /** Escribe un renglón de la bitácora del fondo y devuelve su id. */
  private async registrarCambioFondo(args: {
    fondo: FondoRow;
    motivo: string;
    fecha: string;
    anterior: number | null;
    nuevo: number | null;
    notas?: string | null;
    userId: string;
  }): Promise<string> {
    const { data, error } = await this.supabase.service
      .from('caja_chica_fondo_cambio')
      .insert({
        fondo_id: args.fondo.id,
        motivo: args.motivo,
        fecha: args.fecha,
        monto_anterior: args.anterior,
        monto_nuevo: args.nuevo,
        fondo_origen_id:
          (args.fondo as { fondo_origen_id?: string | null }).fondo_origen_id ??
          null,
        notas: args.notas?.trim() || null,
        created_by: args.userId,
      })
      .select('id')
      .maybeSingle();
    if (error || !data) {
      throw new Error(
        `No se pudo registrar el cambio del fondo: ${error?.message ?? 'sin respuesta'}`,
      );
    }
    const fila: { id: string } = data;
    return fila.id;
  }

  /** Compensación: retira un renglón de la bitácora (nunca lanza). */
  private async deshacerCambioFondo(cambioId: string): Promise<void> {
    const { error } = await this.supabase.service
      .from('caja_chica_fondo_cambio')
      .delete()
      .eq('id', cambioId);
    if (error) {
      this.logger.error(
        `Caja chica: no se pudo retirar el renglón ${cambioId} de la bitácora del fondo: ${error.message}`,
      );
    }
  }

  /** Compensación: retira un AJUSTE de fondo (su espejo se va con él). */
  private async deshacerAjusteDeFondo(movimientoId: string): Promise<void> {
    const { error } = await this.supabase.service
      .from('caja_chica_movimiento')
      .delete()
      .eq('id', movimientoId);
    if (error) {
      this.logger.error(
        `Caja chica: no se pudo retirar el ajuste ${movimientoId}: ${error.message}`,
      );
    }
  }

  /**
   * El AJUSTE que mueve el efectivo de un cambio de fondo o de un cierre
   * (`monto` con signo, visto desde ESTA caja) y su ESPEJO en la caja madre,
   * con el signo contrario. Si el espejo no se puede escribir, el ajuste se
   * retira: jamás efectivo movido de un solo lado.
   */
  private async ajusteDeFondo(args: {
    fondo: FondoRow;
    monto: number;
    fecha: string;
    cambioId: string;
    referencia: string;
    referenciaMadre: string;
    notas?: string | null;
    userId: string;
  }): Promise<string> {
    const { data, error } = await this.supabase.service
      .from('caja_chica_movimiento')
      .insert({
        fondo_id: args.fondo.id,
        tipo: TipoMovimientoCaja.AJUSTE,
        monto: args.monto,
        moneda: args.fondo.moneda,
        fecha: args.fecha,
        referencia: args.referencia.slice(0, 100),
        notas: args.notas?.trim() || null,
        cambio_fondo_id: args.cambioId,
        registrado_por: args.userId,
        created_by: args.userId,
        updated_by: args.userId,
      })
      .select('id')
      .maybeSingle();
    if (error || !data) {
      throw new Error(
        `No se pudo registrar el ajuste: ${error?.message ?? 'sin respuesta'}`,
      );
    }
    const filaMov: { id: string } = data;
    const movimientoId = filaMov.id;
    const origenId = (args.fondo as { fondo_origen_id?: string | null })
      .fondo_origen_id;
    if (origenId) {
      const madre = (await this.findFondo(origenId)) as { moneda: string };
      const { error: espErr } = await this.supabase.service
        .from('caja_chica_movimiento')
        .insert({
          fondo_id: origenId,
          tipo: TipoMovimientoCaja.AJUSTE,
          monto: round2(-args.monto),
          moneda: madre.moneda,
          fecha: args.fecha,
          referencia: args.referenciaMadre.slice(0, 100),
          notas: 'Espejo automático del movimiento en la caja vinculada.',
          espejo_de_id: movimientoId,
          cambio_fondo_id: args.cambioId,
          registrado_por: args.userId,
          created_by: args.userId,
          updated_by: args.userId,
        });
      if (espErr) {
        await this.deshacerAjusteDeFondo(movimientoId);
        throw new Error(`No se pudo registrar el espejo: ${espErr.message}`);
      }
    }
    return movimientoId;
  }

  /**
   * `POST /v1/caja-chica/fondos/:id/monto`: cambia el monto del fondo y lo
   * deja en la bitácora. Con `entregado: true` registra además la entrega (o
   * la devolución) de la diferencia como movimiento aparte.
   */
  async cambiarMontoFondo(
    id: string,
    dto: CambiarMontoFondoDto,
    userId: string,
    actorRol?: Rol,
    interno?: PasoDeUpdateFondo,
  ) {
    const fondo = (await this.findFondo(id)) as FondoRow;
    this.assertFondoVisible(fondo as unknown as FondoConDueno, actorRol);
    if (!interno?.quienMueveYaRevisado) {
      await this.assertCajaLaMueve(fondo, userId, actorRol);
    }
    this.assertCajaAbierta(fondo);
    const anterior = montoFondoDe(fondo.monto_fondo);
    const nuevo = round2(dto.monto_fondo);
    const entrega = dto.entregado === true;
    if (anterior === nuevo) {
      if (entrega) {
        throw new BadRequestException(
          `El fondo ya es de ${montoTexto(nuevo)}: no hay diferencia que entregar.`,
        );
      }
      return { ...fondo, cambio: null, movimiento_id: null };
    }
    if (entrega && (anterior == null || fondo.es_acumulada === true)) {
      throw new BadRequestException({
        message:
          'La diferencia solo se registra en un fondo fijo que ya tenía monto: la primera entrega del fondo se captura como reposición.',
        error: 'ENTREGA_NO_APLICA',
      });
    }
    const fecha = this.fechaDeCambio(dto.fecha);
    // El cambio mueve lo por reponer desde su fecha: un mes cerrado no se
    // toca (invariante 89), y un cambio fechado ANTES de otro ya registrado
    // dejaría la cadena «de cuánto a cuánto» sin sentido.
    await assertMesAbierto(
      this.supabase.service,
      fecha.slice(0, 7),
      'caja_chica',
    );
    const { data: previos, error: prevErr } = await this.supabase.service
      .from('caja_chica_fondo_cambio')
      .select('fecha')
      .eq('fondo_id', id)
      .eq('motivo', MOTIVO_CAMBIO_MONTO);
    if (prevErr) throw new Error(prevErr.message);
    const ultimaFecha = ((previos ?? []) as Array<{ fecha: string }>).reduce(
      (max, c) => (c.fecha > max ? c.fecha : max),
      '',
    );
    if (ultimaFecha && fecha < ultimaFecha) {
      throw new BadRequestException(
        'Este fondo ya tiene un cambio de monto con fecha posterior: usa esa fecha o una más reciente.',
      );
    }
    const origenId = (fondo as { fondo_origen_id?: string | null })
      .fondo_origen_id;
    if (entrega && origenId) await this.assertMadreAbierta(origenId);

    const diferencia = round2(nuevo - (anterior ?? 0));
    const cambioId = await this.registrarCambioFondo({
      fondo,
      motivo: MOTIVO_CAMBIO_MONTO,
      fecha,
      anterior,
      nuevo,
      notas: dto.notas,
      userId,
    });
    const { data, error } = await this.supabase.service
      .from('caja_chica_fondo')
      .update({ monto_fondo: nuevo, updated_by: userId })
      .eq('id', id)
      .select(FONDO_COLS)
      .maybeSingle();
    if (error || !data) {
      await this.deshacerCambioFondo(cambioId);
      throw new Error(error?.message ?? `Fondo ${id} not found`);
    }
    let movimientoId: string | null = null;
    if (entrega) {
      const nombre = nombreEmbed(fondo.usuario) ?? 'caja vinculada';
      try {
        movimientoId = await this.ajusteDeFondo({
          fondo,
          monto: diferencia,
          fecha,
          cambioId,
          referencia:
            diferencia > 0
              ? `Aumento de fondo: ${textoCambioFondo(anterior, nuevo).toLowerCase()}`
              : `Reducción de fondo: ${textoCambioFondo(anterior, nuevo).toLowerCase()}`,
          referenciaMadre:
            diferencia > 0
              ? `Aumento de fondo a ${nombre}`
              : `Reducción de fondo de ${nombre}`,
          notas: dto.notas,
          userId,
        });
      } catch (e) {
        // Sin la entrega no hay cambio: el fondo vuelve a su monto.
        await this.supabase.service
          .from('caja_chica_fondo')
          .update({ monto_fondo: anterior, updated_by: userId })
          .eq('id', id);
        await this.deshacerCambioFondo(cambioId);
        throw e;
      }
    }
    return {
      ...(data as unknown as FondoRow),
      cambio: {
        id: cambioId,
        fecha,
        monto_anterior: anterior,
        monto_nuevo: nuevo,
        diferencia,
      },
      movimiento_id: movimientoId,
    };
  }

  /**
   * Lo que hay que saber ANTES de cerrar una caja, del MISMO libro que su
   * tarjeta y su Excel: efectivo que conserva, lo que se le debe, gastos sin
   * reponer, y si algo impide el cierre.
   */
  private async datosDeCierre(fondo: FondoRow): Promise<DatosCierreCaja> {
    const { historial } = await this.cargarLibro(fondo);
    const ultima = historial[historial.length - 1];
    const saldoLibro = ultima ? round2(ultima.saldo) : 0;
    const dueno = unwrapEmbed<{ estado?: unknown }>(fondo.usuario);
    const nombre = nombreEmbed(fondo.usuario);
    const origenId =
      (fondo as { fondo_origen_id?: string | null }).fondo_origen_id ?? null;
    const [hijasRes, madreNombre] = await Promise.all([
      this.supabase.service
        .from('caja_chica_fondo')
        .select('id')
        .eq('fondo_origen_id', fondo.id)
        .limit(1),
      origenId ? this.nombreDeFondo(origenId) : Promise.resolve(null),
    ]);
    if (hijasRes.error) throw new Error(hijasRes.error.message);
    const activo = (fondo as { activo?: unknown }).activo !== false;
    const seLeDebe = Math.max(0, round2(-saldoLibro));
    let codigo: string | null = null;
    let motivo: string | null = null;
    if (!activo) {
      codigo = 'CAJA_YA_CERRADA';
      motivo = 'Esta caja ya está cerrada.';
    } else if ((hijasRes.data ?? []).length > 0) {
      codigo = 'CAJA_FONDEA_OTRAS';
      motivo =
        'Esta caja fondea otras cajas: quita esos vínculos (Usuarios) antes de cerrarla.';
    } else if (seLeDebe > 0) {
      codigo = 'CAJA_CON_SALDO_A_FAVOR';
      motivo = `Según el libro, a ${nombre ?? 'esta persona'} se le deben ${montoTexto(seLeDebe)}: registra primero su reposición (así queda su Excel) y después cierra la caja. Si no se le van a pagar, registra un ajuste por ese monto.`;
    }
    return {
      fondo_id: fondo.id,
      usuario_id: fondo.usuario_id,
      nombre,
      moneda: fondo.moneda,
      activo,
      es_acumulada: fondo.es_acumulada === true,
      monto_fondo: montoFondoDe(fondo.monto_fondo),
      saldo_libro: saldoLibro,
      efectivo_en_caja: Math.max(0, saldoLibro),
      se_le_debe: seLeDebe,
      por_reponer: ultima ? ultima.por_reponer : 0,
      gastos_pendientes: gastosPendientesDe(historial),
      usuario_inactivo: dueno?.estado === 'INACTIVO',
      caja_madre: origenId ? { fondo_id: origenId, nombre: madreNombre } : null,
      puede_cerrar: codigo === null,
      codigo_bloqueo: codigo,
      motivo_bloqueo: motivo,
    };
  }

  /** `GET /v1/caja-chica/fondos/:id/cierre`: la vista previa del cierre. */
  async previewCierre(id: string, actorRol?: Rol): Promise<DatosCierreCaja> {
    const fondo = (await this.findFondo(id)) as FondoRow;
    this.assertFondoVisible(fondo as unknown as FondoConDueno, actorRol);
    return this.datosDeCierre(fondo);
  }

  /**
   * `POST /v1/caja-chica/fondos/:id/cerrar`. Reglas:
   *  · a quien se le debe (saldo del libro negativo) primero se le repone:
   *    409 `CAJA_CON_SALDO_A_FAVOR`;
   *  · si conserva efectivo, hay que DECIR si lo devolvió
   *    (`efectivo_devuelto`): sin respuesta, 409 `CAJA_CON_EFECTIVO`. Con
   *    `true` la devolución se registra sola (AJUSTE marcado + espejo en la
   *    caja madre); con `false` la caja se cierra con ese saldo a la vista;
   *  · los gastos sin reponer NO se le reponen: quedan en su libro y la caja
   *    madre los pide a la empresa (su fondo regresa a «debe estar en mi
   *    caja»).
   */
  async cerrarFondo(
    id: string,
    dto: CerrarFondoDto,
    userId: string,
    actorRol?: Rol,
    interno?: PasoDeUpdateFondo,
  ) {
    const fondo = (await this.findFondo(id)) as FondoRow;
    this.assertFondoVisible(fondo as unknown as FondoConDueno, actorRol);
    if (!interno?.quienMueveYaRevisado) {
      await this.assertCajaLaMueve(fondo, userId, actorRol);
    }
    const datos = await this.datosDeCierre(fondo);
    if (!datos.puede_cerrar) {
      throw new ConflictException({
        message: datos.motivo_bloqueo,
        error: datos.codigo_bloqueo,
        details: datos,
      });
    }
    const efectivo = datos.efectivo_en_caja;
    if (efectivo > 0 && typeof dto.efectivo_devuelto !== 'boolean') {
      throw new ConflictException({
        message: `Según el libro, ${datos.nombre ?? 'esta persona'} conserva ${montoTexto(efectivo)} en efectivo: indica si ya los devolvió antes de cerrar la caja.`,
        error: 'CAJA_CON_EFECTIVO',
        details: datos,
      });
    }
    const devuelve = efectivo > 0 && dto.efectivo_devuelto === true;
    const fecha = this.fechaDeCambio(dto.fecha);
    const origenId = datos.caja_madre?.fondo_id ?? null;
    if (devuelve) {
      await assertMesAbierto(
        this.supabase.service,
        fecha.slice(0, 7),
        'caja_chica',
      );
      if (origenId) await this.assertMadreAbierta(origenId);
    }
    const cambioId = await this.registrarCambioFondo({
      fondo,
      motivo: MOTIVO_CIERRE,
      fecha,
      anterior: datos.monto_fondo,
      nuevo: null,
      notas: dto.notas,
      userId,
    });
    let movimientoId: string | null = null;
    let cerrado: unknown;
    try {
      if (devuelve) {
        movimientoId = await this.ajusteDeFondo({
          fondo,
          monto: round2(-efectivo),
          fecha,
          cambioId,
          referencia: 'Devolución por cierre de caja',
          referenciaMadre: `Devolución por cierre de la caja de ${datos.nombre ?? 'caja vinculada'}`,
          notas: dto.notas,
          userId,
        });
      }
      const { data, error } = await this.supabase.service
        .from('caja_chica_fondo')
        .update({ activo: false, updated_by: userId })
        .eq('id', id)
        .select(FONDO_COLS)
        .maybeSingle();
      if (error || !data) {
        throw new Error(error?.message ?? `Fondo ${id} not found`);
      }
      cerrado = data;
    } catch (e) {
      if (movimientoId) await this.deshacerAjusteDeFondo(movimientoId);
      await this.deshacerCambioFondo(cambioId);
      throw e;
    }
    await this.supabase.service
      .from('usuario')
      .update({ tiene_fondo_caja: false })
      .eq('id', fondo.usuario_id);
    return {
      ...(cerrado as FondoRow),
      resumen_cierre: {
        fecha,
        efectivo_devuelto: devuelve ? efectivo : 0,
        saldo_pendiente: devuelve ? 0 : datos.saldo_libro,
        por_reponer: datos.por_reponer,
        gastos_pendientes: datos.gastos_pendientes,
        caja_madre: datos.caja_madre,
      },
      movimiento_id: movimientoId,
    };
  }

  /** `POST /v1/caja-chica/fondos/:id/reabrir`. */
  async reabrirFondo(
    id: string,
    dto: ReabrirFondoDto,
    userId: string,
    actorRol?: Rol,
    interno?: PasoDeUpdateFondo,
  ) {
    const fondo = (await this.findFondo(id)) as FondoRow;
    this.assertFondoVisible(fondo as unknown as FondoConDueno, actorRol);
    if (!interno?.quienMueveYaRevisado) {
      await this.assertCajaLaMueve(fondo, userId, actorRol);
    }
    if ((fondo as { activo?: unknown }).activo === true) {
      throw new ConflictException({
        message: 'Esta caja ya está abierta.',
        error: 'CAJA_YA_ABIERTA',
      });
    }
    const dueno = unwrapEmbed<{ estado?: unknown }>(fondo.usuario);
    if (dueno?.estado === 'INACTIVO') {
      throw new ConflictException({
        message: `${nombreEmbed(fondo.usuario) ?? 'Esta persona'} está dada de baja: reactiva primero al usuario (Usuarios) para reabrir su caja.`,
        error: 'USUARIO_DADO_DE_BAJA',
      });
    }
    const origenId = (fondo as { fondo_origen_id?: string | null })
      .fondo_origen_id;
    if (origenId) await this.assertMadreAbierta(origenId);
    const cambioId = await this.registrarCambioFondo({
      fondo,
      motivo: MOTIVO_REAPERTURA,
      fecha: hoyCancun(),
      anterior: null,
      nuevo: montoFondoDe(fondo.monto_fondo),
      notas: dto.notas,
      userId,
    });
    const { data, error } = await this.supabase.service
      .from('caja_chica_fondo')
      .update({ activo: true, updated_by: userId })
      .eq('id', id)
      .select(FONDO_COLS)
      .maybeSingle();
    if (error || !data) {
      await this.deshacerCambioFondo(cambioId);
      throw new Error(error?.message ?? `Fondo ${id} not found`);
    }
    await this.supabase.service
      .from('usuario')
      .update({ tiene_fondo_caja: true })
      .eq('id', fondo.usuario_id);
    return data;
  }

  // ===== Movimientos =====

  async createMovimiento(
    fondoId: string,
    dto: CreateCajaMovimientoDto,
    userId: string,
    actorRol?: Rol,
  ) {
    const fondo = (await this.findFondo(fondoId)) as { moneda: MonedaCaja }; // 404 si no existe
    this.assertFondoVisible(fondo as unknown as FondoConDueno, actorRol);
    await this.assertCajaLaMueve(fondo, userId, actorRol);
    // Una caja CERRADA no se mueve (23-dic-2026, invariante 155).
    this.assertCajaAbierta(fondo);

    if (dto.monto === 0)
      throw new BadRequestException('El monto no puede ser cero.');
    if (dto.tipo !== TipoMovimientoCaja.AJUSTE && dto.monto < 0) {
      throw new BadRequestException(
        'REPOSICION y REINTEGRO requieren un monto positivo.',
      );
    }
    // El saldo del fondo se calcula en una sola moneda: rechazar mezclas.
    if (dto.moneda && dto.moneda !== fondo.moneda) {
      throw new BadRequestException(
        `El fondo maneja ${fondo.moneda}; registra el movimiento en esa moneda.`,
      );
    }
    // CIERRE DE MES (16-oct-2026, invariante 89): un movimiento de caja
    // chica con fecha en un mes cerrado ⇒ 409 MES_CERRADO.
    await assertMesAbierto(
      this.supabase.service,
      (dto.fecha || hoyCancun()).slice(0, 7),
      'caja_chica',
    );

    const { data, error } = await this.supabase.service
      .from('caja_chica_movimiento')
      .insert({
        fondo_id: fondoId,
        tipo: dto.tipo,
        monto: dto.monto,
        moneda: fondo.moneda,
        // Sin fecha ⇒ HOY en Cancún (invariante 83): el `DEFAULT
        // CURRENT_DATE` de la BD corre en UTC y de 19:00 a 23:59 Cancún ya
        // es «mañana» — la reposición y su espejo (que copia esta fecha)
        // quedaban un día adelante y el libro contaba como repuestos los
        // gastos de ese día siguiente.
        fecha: dto.fecha || hoyCancun(),
        autorizado_por: dto.autorizado_por ?? null,
        referencia: dto.referencia ?? null,
        notas: dto.notas ?? null,
        registrado_por: userId,
        created_by: userId,
        updated_by: userId,
      })
      .select(MOV_COLS)
      .maybeSingle();
    if (error) {
      if (error.code === '23503')
        throw new BadRequestException(
          `Referencia no encontrada: ${error.message}`,
        );
      throw new Error(error.message);
    }
    // Caja VINCULADA: la REPOSICIÓN genera su REINTEGRO espejo en la caja
    // madre — si el espejo no se puede escribir, la reposición se REVIERTE
    // (jamás dinero entregado sin descontar de la madre en silencio).
    const origenId = (fondo as { fondo_origen_id?: string | null })
      .fondo_origen_id;
    if (dto.tipo === TipoMovimientoCaja.REPOSICION && origenId) {
      try {
        await this.insertarEspejo(
          data as { id: string; monto: number | string; fecha: string | null },
          fondoId,
          origenId,
          userId,
        );
      } catch (e) {
        await this.supabase.service
          .from('caja_chica_movimiento')
          .delete()
          .eq('id', (data as { id: string }).id);
        throw e;
      }
    }
    return data!;
  }

  /** Nombre del dueño de un fondo (para las notas de los espejos). */
  private async nombreDeFondo(fondoId: string): Promise<string> {
    const { data } = await this.supabase.service
      .from('caja_chica_fondo')
      .select('usuario:usuario!usuario_id(nombre)')
      .eq('id', fondoId)
      .maybeSingle();
    const u = data?.usuario as
      | { nombre?: string }
      | { nombre?: string }[]
      | null;
    const nombre = Array.isArray(u) ? u[0]?.nombre : u?.nombre;
    return nombre ?? 'caja vinculada';
  }

  /** Inserta el REINTEGRO espejo de una reposición en la caja madre. */
  private async insertarEspejo(
    mov: { id: string; monto: number | string; fecha: string | null },
    fondoHijaId: string,
    origenId: string,
    userId: string,
  ) {
    const nombre = await this.nombreDeFondo(fondoHijaId);
    const origen = (await this.findFondo(origenId)) as {
      moneda: string;
      activo: boolean;
    };
    // Madre CERRADA: el descuento caería en una caja invisible (la lista
    // oculta las cerradas). Error claro; la reposición de la hija se
    // revierte en createMovimiento.
    if (origen.activo !== true) {
      throw new BadRequestException(
        'La caja madre que fondea esta caja está cerrada: reábrela o quita el vínculo (Usuarios) antes de registrar la reposición.',
      );
    }
    const { error } = await this.supabase.service
      .from('caja_chica_movimiento')
      .insert({
        fondo_id: origenId,
        tipo: TipoMovimientoCaja.REINTEGRO,
        monto: Number(mov.monto),
        moneda: origen.moneda,
        fecha: mov.fecha ?? undefined,
        referencia: `Fondeo a ${nombre}`,
        notas: 'Espejo automático de la reposición en la caja vinculada.',
        espejo_de_id: mov.id,
        registrado_por: userId,
        created_by: userId,
        updated_by: userId,
      });
    if (error)
      throw new Error(`No se pudo registrar el espejo: ${error.message}`);
  }

  /**
   * Valida el vínculo caja hija → caja madre: existe y está activa, misma
   * moneda, sin auto-vínculo ni ciclos (A→B→A dejaría espejos confusos).
   */
  private async validarVinculo(fondoId: string, origenId: string) {
    if (fondoId === origenId)
      throw new BadRequestException('Una caja no puede fondearse a sí misma.');
    const hijo = (await this.findFondo(fondoId)) as { moneda: string };
    const origen = (await this.findFondo(origenId)) as {
      moneda: string;
      activo: boolean;
      fondo_origen_id?: string | null;
    };
    if (origen.activo !== true)
      throw new BadRequestException('La caja madre está cerrada.');
    if (origen.moneda !== hijo.moneda)
      throw new BadRequestException(
        'Las dos cajas deben manejar la misma moneda.',
      );
    // Ciclos: sube por la cadena de orígenes desde la madre propuesta.
    let cursor = origen.fondo_origen_id ?? null;
    for (let i = 0; i < 10 && cursor; i++) {
      if (cursor === fondoId)
        throw new BadRequestException(
          'Vínculo circular: esa caja (directa o indirectamente) se fondea desde esta.',
        );
      const { data } = await this.supabase.service
        .from('caja_chica_fondo')
        .select('fondo_origen_id')
        .eq('id', cursor)
        .maybeSingle();
      cursor = (data?.fondo_origen_id as string | null) ?? null;
    }
  }

  /**
   * Espejos RETROACTIVOS al vincular: cada REPOSICIÓN ya registrada en la
   * caja hija sin espejo genera su REINTEGRO en la madre — así el fondeo
   * histórico ("el fondo que les di salió de mi caja") queda descontado.
   */
  private async crearEspejosRetroactivos(
    fondoId: string,
    origenId: string,
    userId: string,
  ) {
    const { data: repos, error } = await this.supabase.service
      .from('caja_chica_movimiento')
      .select('id, monto, fecha')
      .eq('fondo_id', fondoId)
      .eq('tipo', TipoMovimientoCaja.REPOSICION);
    if (error) throw new Error(error.message);
    const ids = (repos ?? []).map((m) => m.id as string);
    if (ids.length === 0) return;
    const { data: conEspejo, error: espErr } = await this.supabase.service
      .from('caja_chica_movimiento')
      .select('espejo_de_id')
      .in('espejo_de_id', ids);
    if (espErr) throw new Error(espErr.message);
    const ya = new Set((conEspejo ?? []).map((m) => m.espejo_de_id as string));
    for (const m of repos ?? []) {
      if (ya.has(m.id as string)) continue;
      await this.insertarEspejo(m, fondoId, origenId, userId);
    }
  }

  /**
   * Corrige un movimiento ya registrado (caso Mari, 18-ago: el ingreso quedó
   * sin la fecha real y no había forma de corregirlo). El saldo del fondo es
   * DERIVADO de los movimientos: editar recalcula solo. La moneda no se
   * toca — la del fondo manda.
   */
  async updateMovimiento(
    id: string,
    dto: UpdateCajaMovimientoDto,
    userId: string,
    actorRol?: Rol,
  ) {
    const { data: mov, error: readErr } = await this.supabase.service
      .from('caja_chica_movimiento')
      .select(MOV_COLS)
      .eq('id', id)
      .maybeSingle();
    if (readErr) throw new Error(readErr.message);
    if (!mov) throw new NotFoundException(`Movimiento ${id} not found`);
    const fondoDelMov = await this.findFondo(
      (mov as { fondo_id: string }).fondo_id,
    );
    this.assertFondoVisible(fondoDelMov as unknown as FondoConDueno, actorRol);
    await this.assertCajaLaMueve(fondoDelMov, userId, actorRol);
    // Una caja CERRADA no se mueve (23-dic-2026, invariante 155).
    this.assertCajaAbierta(fondoDelMov);
    // Un ESPEJO sigue a su origen: se corrige desde la reposición de la
    // caja vinculada, nunca directo (divergirían los dos lados).
    if ((mov as { espejo_de_id?: string | null }).espejo_de_id) {
      throw new ConflictException(
        'Este movimiento es el espejo de un fondeo automático: corrígelo desde la reposición de la caja vinculada.',
      );
    }
    const tipo = dto.tipo ?? (mov.tipo as TipoMovimientoCaja);
    const monto = dto.monto ?? Number(mov.monto);
    // El AJUSTE de un cambio de fondo o de un cierre vale lo que dice la
    // bitácora: solo se le corrigen fecha y notas.
    const deCambioDeFondo =
      (mov as { cambio_fondo_id?: string | null }).cambio_fondo_id != null;
    if (
      deCambioDeFondo &&
      (tipo !== (mov.tipo as TipoMovimientoCaja) ||
        round2(monto) !== round2(Number(mov.monto)))
    ) {
      throw new ConflictException({
        message:
          'Este movimiento nació de un cambio de fondo o de un cierre de caja: solo se le corrigen la fecha y las notas. Si el monto está mal, elimínalo y registra el cambio de nuevo.',
        error: 'MOVIMIENTO_DE_CAMBIO_DE_FONDO',
      });
    }
    // CIERRE DE MES (invariante 89): corregir monto, tipo o fecha de un
    // movimiento de un mes cerrado (o llevarlo a uno) ⇒ 409 MES_CERRADO.
    if (
      dto.monto !== undefined ||
      dto.tipo !== undefined ||
      dto.fecha !== undefined
    ) {
      const fechaAntes = (mov as { fecha?: string | null }).fecha ?? null;
      await assertMesAbierto(
        this.supabase.service,
        [fechaAntes?.slice(0, 7), dto.fecha ? dto.fecha.slice(0, 7) : null],
        'caja_chica',
      );
    }
    if (monto === 0)
      throw new BadRequestException('El monto no puede ser cero.');
    if (tipo !== TipoMovimientoCaja.AJUSTE && monto < 0) {
      throw new BadRequestException(
        'REPOSICION y REINTEGRO requieren un monto positivo.',
      );
    }
    const { data, error } = await this.supabase.service
      .from('caja_chica_movimiento')
      .update({
        tipo,
        monto,
        ...(dto.fecha !== undefined ? { fecha: dto.fecha } : {}),
        ...(dto.autorizado_por !== undefined
          ? { autorizado_por: dto.autorizado_por || null }
          : {}),
        ...(dto.referencia !== undefined
          ? { referencia: dto.referencia || null }
          : {}),
        ...(dto.notas !== undefined ? { notas: dto.notas || null } : {}),
        updated_by: userId,
      })
      .eq('id', id)
      .select(MOV_COLS)
      .maybeSingle();
    if (error) throw new Error(error.message);
    // Sincroniza el ESPEJO en la caja madre (si esta reposición lo tiene):
    // mismo monto y fecha; si el movimiento dejó de ser REPOSICIÓN, el
    // espejo se elimina (el fondeo ya no existe).
    const { data: espejo, error: espErr } = await this.supabase.service
      .from('caja_chica_movimiento')
      .select('id')
      .eq('espejo_de_id', id)
      .maybeSingle();
    if (espErr) throw new Error(espErr.message);
    if (espejo) {
      if (deCambioDeFondo) {
        // Espejo de un AJUSTE de fondo: su monto es el contrario y no cambia
        // (arriba se rechazó); solo lo sigue la fecha.
        if (dto.fecha !== undefined) {
          const { error: syncErr } = await this.supabase.service
            .from('caja_chica_movimiento')
            .update({ fecha: dto.fecha, updated_by: userId })
            .eq('id', espejo.id as string);
          if (syncErr) throw new Error(syncErr.message);
        }
      } else if (tipo === TipoMovimientoCaja.REPOSICION) {
        const { error: syncErr } = await this.supabase.service
          .from('caja_chica_movimiento')
          .update({
            monto,
            ...(dto.fecha !== undefined ? { fecha: dto.fecha } : {}),
            updated_by: userId,
          })
          .eq('id', espejo.id as string);
        if (syncErr) throw new Error(syncErr.message);
      } else {
        const { error: delErr } = await this.supabase.service
          .from('caja_chica_movimiento')
          .delete()
          .eq('id', espejo.id as string);
        if (delErr) throw new Error(delErr.message);
      }
    } else if (
      tipo === TipoMovimientoCaja.REPOSICION &&
      (mov as { tipo: string }).tipo !== TipoMovimientoCaja.REPOSICION
    ) {
      // SOLO cuando el movimiento CAMBIÓ a reposición en ESTA edición. Una
      // reposición pre-vínculo que se corrige (fecha/notas — caso Mari) NO
      // genera espejo en silencio: el histórico solo se descuenta con el
      // opt-in "retroactivo" al vincular (hallazgo adversarial 20-ago).
      const fondo = fondoDelMov as { fondo_origen_id?: string | null };
      if (fondo.fondo_origen_id) {
        await this.insertarEspejo(
          data as { id: string; monto: number | string; fecha: string | null },
          (mov as { fondo_id: string }).fondo_id,
          fondo.fondo_origen_id,
          userId,
        );
      }
    }
    return data!;
  }

  /** Elimina un movimiento (la UI confirma): el saldo recalcula solo.
   * Borrar una REPOSICIÓN de caja vinculada arrastra su espejo (CASCADE);
   * el espejo directo no se borra — se quita desde su origen. */
  async removeMovimiento(id: string, actorRol?: Rol, actorId?: string) {
    const { data: mov, error: readErr } = await this.supabase.service
      .from('caja_chica_movimiento')
      .select('id, fondo_id, espejo_de_id, fecha')
      .eq('id', id)
      .maybeSingle();
    if (readErr) throw new Error(readErr.message);
    if (!mov) throw new NotFoundException(`Movimiento ${id} not found`);
    const fondoDelMov = await this.findFondo(
      (mov as { fondo_id: string }).fondo_id,
    );
    this.assertFondoVisible(fondoDelMov as unknown as FondoConDueno, actorRol);
    await this.assertCajaLaMueve(fondoDelMov, actorId, actorRol);
    // Una caja CERRADA no se mueve (23-dic-2026, invariante 155).
    this.assertCajaAbierta(fondoDelMov);
    // CIERRE DE MES (invariante 89): borrar un movimiento de un mes cerrado.
    await assertMesAbierto(
      this.supabase.service,
      typeof mov.fecha === 'string' ? mov.fecha.slice(0, 7) : null,
      'caja_chica',
    );
    if (mov.espejo_de_id) {
      throw new ConflictException(
        'Este movimiento es el espejo de un fondeo automático: elimina (o corrige) la reposición de la caja vinculada y el espejo se va con ella.',
      );
    }
    const { data, error } = await this.supabase.service
      .from('caja_chica_movimiento')
      .delete()
      .eq('id', id)
      .select('id')
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw new NotFoundException(`Movimiento ${id} not found`);
    return { ok: true };
  }

  // ===== App del piloto =====

  /** Fondo del usuario actual con saldo y movimientos recientes. null si no tiene. */
  async getMyFondo(userId: string) {
    const { data: fondo, error } = await this.supabase.service
      .from('caja_chica_fondo')
      .select(FONDO_COLS)
      .eq('usuario_id', userId)
      .eq('activo', true)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!fondo) {
      return {
        fondo: null,
        saldo: 0,
        movimientos: [],
        gastos: [],
        efectivo_otras_monedas: [],
      };
    }

    const fo = fondo as Record<string, unknown> & {
      id: string;
      moneda: string;
    };
    // LA CAJA SE VE COMPLETA (19-nov-2026, invariante 141): del 16-oct al
    // 19-nov (0.0.85, invariante 86) las LISTAS devueltas (movimientos
    // recientes y gastos EFECTIVO) se recortaban a fecha ≥ inicio oficial
    // mientras el saldo salía del libro completo. Reporte de la oficina:
    // «había registrado unos gastos de taxi y ahorita ya no están; ahora me
    // marca que tengo más dinero». Los taxis eran de AGOSTO y su reposición
    // de SEPTIEMBRE: la lista enseñaba la reposición sin los gastos que
    // reponía y, aunque el saldo era el correcto, nada cuadraba a la vista.
    // La caja es un libro corrido: lista y saldo leen lo MISMO, sin piso.
    // GASTOS POR PAGAR (invariante 93): con la migración, el EFECTIVO por
    // pagar vigente sale del saldo, de la lectura y de la lista `gastos` y
    // viaja aparte en `por_pagar`; sin por pagar, todo byte a byte igual.
    const conPorPagar = await porPagarDisponible(this.supabase.service);
    const hoyPP = hoyCancun();
    const movsRecientesQ = this.supabase.service
      .from('caja_chica_movimiento')
      .select(MOV_COLS)
      .eq('fondo_id', fo.id);
    const gastosListaQ = this.supabase.service
      .from('gasto')
      .select(
        `id, fecha_gasto, monto, moneda, categoria, lugar, notas, vuelo_id, created_at, vuelo:vuelo_id(folio)${colsPorPagar(conPorPagar)}`,
      )
      .eq('medio_pago', 'EFECTIVO')
      .eq('usuario_captura_id', userId);
    const [movsRes, gastosRes, gastosListaRes] = await Promise.all([
      movsRecientesQ
        .order('fecha', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(20),
      this.supabase.service
        .from('gasto')
        .select(
          conPorPagar
            ? 'id, monto, moneda, fecha_gasto, categoria, lugar, notas, created_at, por_pagar, conciliado'
            : 'monto, moneda',
        )
        .eq('medio_pago', 'EFECTIVO')
        .eq('usuario_captura_id', userId),
      // La LISTA visible de "mi caja" (la app la pinta agrupada por día,
      // como la nota del cliente): los mismos gastos EFECTIVO que alimentan
      // el saldo, con concepto y folio del vuelo. Recientes primero.
      // `created_at` (aditivo, 1-sep-2026): la app gatea Corregir/Borrar por
      // fecha de CAPTURA (ventana de edición), no por fecha del ticket.
      gastosListaQ
        .order('fecha_gasto', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(200),
    ]);
    // El saldo es dinero: nunca calcularlo con datos parciales.
    if (movsRes.error) throw new Error(movsRes.error.message);
    if (gastosRes.error) throw new Error(gastosRes.error.message);
    if (gastosListaRes.error) throw new Error(gastosListaRes.error.message);
    const movs = movsRes.data;
    const todosGastos = (gastosRes.data ?? []) as unknown as Array<
      Record<string, unknown> & { monto: number | string; moneda: string }
    >;
    // El saldo y su lectura: sin los EFECTIVO por pagar vigentes.
    const gastos = efectivoQueCuentaEnCaja(todosGastos, hoyPP, conPorPagar);
    const gastosLista = efectivoQueCuentaEnCaja(
      (gastosListaRes.data ?? []) as unknown as Array<Record<string, unknown>>,
      hoyPP,
      conPorPagar,
    ).map((g) => {
      const vuelo = (Array.isArray(g.vuelo) ? g.vuelo[0] : g.vuelo) as {
        folio?: number;
      } | null;
      const { vuelo: _omit, conciliado: _conciliado, ...rest } = g;
      void _omit;
      void _conciliado;
      return {
        ...rest,
        folio: vuelo?.folio ?? null,
        // ADITIVO (invariante 93), solo con la migración.
        ...(conPorPagar
          ? {
              por_pagar: g.por_pagar === true,
              estado_pago: estadoPagoGasto(g, hoyPP),
            }
          : {}),
      };
    });
    // Lista ADITIVA (invariante 93): EFECTIVO por pagar de la moneda del
    // fondo, aún fuera de la caja.
    const porPagar = conPorPagar
      ? listaPorPagarCaja(
          efectivoPorPagarDeCaja(
            todosGastos.filter((g) => g.moneda === fo.moneda),
            hoyPP,
            conPorPagar,
          ),
          hoyPP,
        )
      : null;

    const allMovs = await this.supabase.service
      .from('caja_chica_movimiento')
      .select('tipo, monto')
      .eq('fondo_id', fo.id);
    if (allMovs.error) throw new Error(allMovs.error.message);
    const efectivo = (gastos ?? []).filter(
      (g) => (g as { moneda: string }).moneda === fo.moneda,
    );
    const esAcumulada =
      (fo as { es_acumulada?: boolean }).es_acumulada === true;
    const saldo = saldoCaja(allMovs.data ?? [], efectivo, esAcumulada);
    // Lectura para el usuario (pedido 29-ago: "que diga lo usado, lo
    // disponible y el total asignado", no un saldo en negativo). Cálculo
    // ADITIVO sobre el mismo saldo — reglas en `lecturaFondo` (fuente única
    // con /me/caja-chica/movimientos):
    //  · asignado  = monto nominal del fondo.
    //  · entregado = Σ reposiciones/ajustes − reintegros registrados.
    //  · gastado   = Σ gastos en EFECTIVO del capturista (misma moneda).
    const asignado = round2(
      Number((fo as { monto_fondo?: unknown }).monto_fondo ?? 0),
    );
    const entregadoTotal = round2(
      (allMovs.data ?? []).reduce(
        (acc, m) => acc + efectoMovimientoCaja(m as CajaMov),
        0,
      ),
    );
    const gastadoTotal = round2(
      efectivo.reduce((acc, g) => acc + Number(g.monto), 0),
    );
    const { usado, disponible } = lecturaFondo({
      saldo,
      asignado,
      entregadoTotal,
      gastadoTotal,
      esAcumulada,
    });

    // Efectivo capturado en OTRA moneda: no alimenta el saldo del fondo (una
    // caja = una moneda y los movimientos de reposición se rechazan en otra
    // divisa), pero también es dinero del capturista que se repone aparte —
    // sin esto un gasto en USD quedaba invisible en el resumen.
    const otras = new Map<string, number>();
    for (const g of gastos ?? []) {
      const moneda = String(g.moneda ?? '');
      if (!moneda || moneda === fo.moneda) continue;
      otras.set(moneda, (otras.get(moneda) ?? 0) + Number(g.monto));
    }
    const efectivoOtrasMonedas = [...otras.entries()].map(
      ([moneda, total]) => ({ moneda, total: round2(total) }),
    );

    return {
      fondo,
      saldo,
      // ADITIVOS (29-ago): lectura amable del fondo; la app vieja los ignora.
      asignado,
      usado,
      disponible,
      entregado_total: entregadoTotal,
      gastado_total: gastadoTotal,
      movimientos: movs ?? [],
      gastos: gastosLista,
      efectivo_otras_monedas: efectivoOtrasMonedas,
      // ADITIVOS (19-oct-2026, invariante 93), solo con la migración.
      ...(porPagar
        ? { por_pagar: porPagar.lista, por_pagar_total: porPagar.total }
        : {}),
    };
  }

  // ===== Historial de MI caja (app, 5-sep-2026) =====

  /**
   * GET /v1/me/caja-chica/movimientos: el MISMO libro que ve la oficina en
   * el detalle del fondo (`cargarLibro` → `historialConSaldo`, fuente única),
   * en orden DESC (fecha, y dentro del día: caja antes que gastos, captura
   * más reciente primero) y con dos cifras por fila:
   *  · `saldo_despues`: saldo crudo del libro tras el movimiento (mismo
   *    signo que la columna Saldo del panel — negativo en caja acumulada).
   *  · `por_reponer_despues`: POSITIVO, lo que falta por reponer tras ese
   *    movimiento; regresa a 0 con una reposición completa (decisión del
   *    cliente 5-sep: coherente con la tarjeta POR REPONER de la app).
   * El corrido se calcula sobre el libro COMPLETO; ?desde/?hasta (días
   * Cancún sobre las fechas de pared) solo recortan lo devuelto. Solo el
   * fondo ACTIVO del usuario autenticado; sin fondo → fondo:null y [].
   */
  async getMyHistorial(userId: string, query: MiCajaHistorialQuery) {
    const limit = query.limit ?? MI_CAJA_HISTORIAL_LIMIT_DEFAULT;
    // SIN piso del inicio oficial (19-nov-2026, invariante 141): la ventana
    // es la pedida (por defecto, los últimos 6 meses). El corrido
    // (`saldo_despues`, `por_reponer_despues`) siempre fue del libro
    // COMPLETO; ahora las filas que lo explican también se ven.
    const desde =
      query.desde ?? restarMeses(hoyCancun(), MI_CAJA_HISTORIAL_MESES_ATRAS);
    const hasta = query.hasta ?? null;
    // Fecha de pared REAL (Date.parse acepta '2026-02-31' y lo desborda a
    // marzo): se exige que el calendario devuelva el mismo día.
    const valida = (d: string) => {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
      if (!m) return false;
      const dt = new Date(
        Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])),
      );
      return !Number.isNaN(dt.getTime()) && dt.toISOString().slice(0, 10) === d;
    };
    if (!valida(desde) || (hasta !== null && !valida(hasta))) {
      throw new BadRequestException(
        'desde/hasta deben ser fechas válidas YYYY-MM-DD.',
      );
    }
    if (hasta !== null && hasta < desde) {
      throw new BadRequestException(
        'hasta debe ser igual o posterior a desde.',
      );
    }

    const { data: fondo, error } = await this.supabase.service
      .from('caja_chica_fondo')
      .select(FONDO_COLS)
      .eq('usuario_id', userId)
      .eq('activo', true)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!fondo) {
      return {
        fondo: null,
        desde,
        hasta,
        count: 0,
        limit,
        truncado: false,
        movimientos: [],
      };
    }

    const fo = fondo as FondoRow;
    const { movs, efectivo, historial } = await this.cargarLibro(fo);
    const esAcumulada = fo.es_acumulada === true;
    const asignado = round2(Number(fo.monto_fondo ?? 0));
    const saldoLibro =
      historial.length > 0 ? historial[historial.length - 1].saldo : 0;
    // Mismo `saldo` que GET /caja-chica/me (acumulada: positivo = por reponer).
    const saldo = saldoCaja(movs as CajaMov[], efectivo, esAcumulada);
    const entregadoTotal = round2(
      movs.reduce((acc, m) => acc + efectoMovimientoCaja(m as CajaMov), 0),
    );
    const gastadoTotal = round2(
      efectivo.reduce((acc, g) => acc + Number(g.monto), 0),
    );
    const { usado, disponible } = lecturaFondo({
      saldo,
      asignado,
      entregadoTotal,
      gastadoTotal,
      esAcumulada,
    });
    const porReponer = porReponerCaja(saldoLibro, entregadoTotal, {
      esAcumulada,
      montoFondo: fo.monto_fondo ?? null,
    });

    // El renglón «cambió el monto del fondo» (23-dic-2026, invariante 155)
    // NO viaja a la app: no es efectivo y la app publicada no conoce ese
    // origen. Su efecto sí: `por_reponer_despues` de las filas que siguen ya
    // se calculó con el fondo nuevo.
    const enVentana = historial.filter(
      (e) =>
        e.origen !== 'fondo' &&
        e.fecha >= desde &&
        (hasta === null || e.fecha <= hasta),
    );
    const recientes = [...enVentana].reverse().slice(0, limit);

    return {
      fondo: {
        id: fo.id,
        moneda: fo.moneda,
        es_acumulada: esAcumulada,
        monto_fondo: asignado > 0 ? asignado : null,
        saldo,
        saldo_libro: saldoLibro,
        por_reponer: porReponer,
        usado,
        disponible,
        asignado,
        ultima_reposicion: this.ultimaReposicion(movs as CajaMov[]),
      },
      desde,
      hasta,
      count: enVentana.length,
      limit,
      truncado: enVentana.length > limit,
      movimientos: recientes.map((e) => ({
        id: e.id,
        origen: e.origen,
        tipo: e.tipo,
        // Fecha de pared YYYY-MM-DD (columna `date`): la app agrupa por este
        // día tal cual, sin convertir zona (diaDesdeFechaSimple).
        fecha: e.fecha,
        created_at: e.created_at,
        monto: e.monto,
        moneda: e.moneda,
        concepto: e.etiqueta ?? CONCEPTO_CAJA[e.tipo] ?? e.tipo,
        descripcion: e.descripcion,
        nota: e.notas,
        referencia: e.referencia,
        categoria: e.categoria,
        categoria_label: e.categoria
          ? etiquetaCategoriaGasto(e.categoria)
          : null,
        lugar: e.lugar,
        folio_vuelo: e.vuelo_folio,
        vuelo_id: e.vuelo_id,
        gasto_id: e.origen === 'gasto' ? e.id : null,
        movimiento_id: e.origen === 'caja' ? e.id : null,
        saldo_despues: e.saldo,
        por_reponer_despues: e.por_reponer,
        registrado_por_nombre: e.registrado_por_nombre,
        autorizado_por_nombre: e.autorizado_por_nombre,
        // ADITIVO (19-oct-2026, invariante 93), solo gastos y con la
        // migración: en el libro un gasto siempre está PAGADO.
        ...(e.origen === 'gasto' && e.estado_pago
          ? { por_pagar: e.por_pagar === true, estado_pago: e.estado_pago }
          : {}),
      })),
    };
  }

  // ===== Excel de la REPOSICIÓN (24-sep-2026) =====

  /**
   * `GET /v1/caja-chica/movimientos/:id/reposicion.xlsx`: lo que ESA
   * reposición repuso — los gastos (y reintegros/ajustes) del libro entre la
   * reposición anterior y ésta, en el orden del historial y con el saldo que
   * el historial ya trae por fila. 404 si el movimiento no existe; 409
   * `MOVIMIENTO_NO_ES_REPOSICION` si es un reintegro/ajuste.
   */
  async reposicionXlsx(
    movimientoId: string,
    actorRol?: Rol,
  ): Promise<{ buffer: Buffer; filename: string }> {
    const { data: mov, error } = await this.supabase.service
      .from('caja_chica_movimiento')
      .select('id, fondo_id, tipo')
      .eq('id', movimientoId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!mov) {
      throw new NotFoundException('Ese movimiento de caja chica ya no existe.');
    }
    await this.assertFondoIdVisible(
      (mov as { fondo_id: string }).fondo_id,
      actorRol,
    );
    const tipo = (mov as { tipo: string }).tipo;
    if (tipo !== TIPO_REPOSICION) {
      throw new ConflictException({
        message: `Solo las reposiciones tienen Excel de lo repuesto; este movimiento es «${CONCEPTO_CAJA[tipo] ?? tipo}».`,
        error: 'MOVIMIENTO_NO_ES_REPOSICION',
        details: { movimiento_id: movimientoId, tipo },
      });
    }
    const fondo = (await this.findFondo(
      (mov as { fondo_id: string }).fondo_id,
    )) as FondoRow;
    const { historial } = await this.cargarLibro(fondo);
    const tramo = tramoDeReposicion(historial, movimientoId);
    if (!tramo) {
      // Imposible con un libro íntegro (la reposición es del mismo fondo):
      // si pasa, mejor un error claro que un Excel con otro periodo.
      throw new ConflictException({
        message:
          'No se encontró la reposición dentro del libro del fondo; recarga e intenta de nuevo.',
        error: 'REPOSICION_FUERA_DEL_LIBRO',
        details: { movimiento_id: movimientoId },
      });
    }
    return this.excelDeTramo('reposicion', fondo, tramo);
  }

  /**
   * `GET /v1/caja-chica/fondos/:id/por-reponer.xlsx`: el MISMO formato para
   * lo PENDIENTE hoy (desde la última reposición hasta el final del libro)
   * — para descargarlo ANTES de registrar la reposición.
   *
   * REPOSICIÓN PARCIAL (28-dic-2026, invariante 156): si la última
   * reposición no dejó la caja completa, el periodo abre en la última que
   * sí (`tramoPendiente`), para que el Excel liste EN QUÉ se gastó lo que
   * sigue por reponer. Una caja que FONDEA otras conserva el tramo de
   * siempre: lo por reponer de su libro incluye lo asignado a sus
   * colaboradores y ninguna reposición la deja «completa».
   */
  async porReponerXlsx(
    fondoId: string,
    actorRol?: Rol,
  ): Promise<{ buffer: Buffer; filename: string }> {
    const fondo = (await this.findFondo(fondoId)) as FondoRow;
    this.assertFondoVisible(fondo as unknown as FondoConDueno, actorRol);
    const [{ historial }, fondea] = await Promise.all([
      this.cargarLibro(fondo),
      this.fondeaOtrasCajas(fondo.id),
    ]);
    const tramo = fondea
      ? tramoDeReposicion(historial, null)!
      : tramoPendiente(historial);
    return this.excelDeTramo('pendiente', fondo, tramo);
  }

  /**
   * ¿Esta caja fondea (o fondeó) otras? Cuenta también las cerradas: sus
   * entregas siguen en el libro. Si la lectura falla responde `true` (warn):
   * el Excel sale con el periodo de siempre, nunca con uno ampliado a ciegas.
   */
  private async fondeaOtrasCajas(fondoId: string): Promise<boolean> {
    const { data, error } = await this.supabase.service
      .from('caja_chica_fondo')
      .select('id')
      .eq('fondo_origen_id', fondoId)
      .limit(1);
    if (error) {
      this.logger.warn(
        `Caja chica: no se pudo leer si la caja ${fondoId} fondea otras; el Excel «Por reponer» sale con el periodo de siempre: ${error.message}`,
      );
      return true;
    }
    return ((data ?? []) as unknown[]).length > 0;
  }

  private async excelDeTramo(
    modo: ModoExcelCaja,
    fondo: FondoRow,
    tramo: TramoReposicion<EntradaLibro>,
  ): Promise<{ buffer: Buffer; filename: string }> {
    if (!this.pyservices) {
      throw new ServiceUnavailableException(
        'El generador de Excel no está disponible en este momento.',
      );
    }
    const origenId = (fondo as { fondo_origen_id?: string | null })
      .fondo_origen_id;
    const idsGastos = tramo.gastos.map((g) => g.id);
    const [extras, madre, avisosExtra, marcadosPagados] = await Promise.all([
      this.extrasDeGastos(idsGastos),
      origenId ? this.nombreDeFondo(origenId) : Promise.resolve(null),
      this.avisosCambiosDeHijas(fondo.id, tramo),
      // Solo UNA reposición tiene contra qué comparar (lo pendiente, no).
      modo === 'reposicion'
        ? marcadosPagadosEnBitacora(
            this.supabase.service,
            idsGastos,
            this.logger,
          )
        : Promise.resolve(new Map<string, string>()),
    ]);
    // El monto del fondo del encabezado es el VIGENTE en ese periodo (un
    // aumento posterior no reescribe el Excel de una reposición vieja).
    const monto = Number(
      (tramo.fondo_vigente !== undefined
        ? tramo.fondo_vigente
        : fondo.monto_fondo) ?? 0,
    );
    const { payload, filename } = armarExcelCaja({
      modo,
      fondo: {
        responsable: nombreEmbed(fondo.usuario) ?? 'Sin nombre',
        moneda: fondo.moneda,
        es_acumulada: fondo.es_acumulada === true,
        monto_fondo: Number.isFinite(monto) && monto > 0 ? monto : null,
        caja_madre: madre,
      },
      tramo,
      extras,
      hoy: hoyCancun(),
      ahora: new Date(),
      marcadosPagados,
      avisosExtra,
    });
    // Hoja dedicada de pyservices; si ese pyservices todavía no tiene el
    // endpoint (deploy desfasado ⇒ null), el MISMO contenido en el export
    // genérico ya desplegado. Nunca un 502 por el orden de los deploys.
    const buffer =
      (await this.pyservices.generateCajaChicaReposicionXlsx(payload)) ??
      (await this.pyservices.generateTablaXlsx(tablaXlsxDeCaja(payload)));
    return { buffer, filename };
  }

  /**
   * Avisos del Excel de una caja MADRE (23-dic-2026, invariante 155): los
   * cambios de monto de las cajas que fondea DENTRO del periodo, para que
   * quien pide el reembolso a la empresa vea qué parte de lo entregado fue
   * aumento de fondo y no reembolso de gastos. Solo texto: no toca ningún
   * número. BEST-EFFORT: si la lectura falla, sin avisos (warn).
   */
  private async avisosCambiosDeHijas(
    fondoId: string,
    tramo: TramoReposicion<EntradaLibro>,
  ): Promise<string[]> {
    try {
      const { data, error } = await this.supabase.service
        .from('caja_chica_fondo_cambio')
        .select(
          'fecha, created_at, monto_anterior, monto_nuevo, fondo:caja_chica_fondo!fondo_id(usuario:usuario!usuario_id(nombre))',
        )
        .eq('fondo_origen_id', fondoId)
        .eq('motivo', MOTIVO_CAMBIO_MONTO);
      if (error) throw new Error(error.message);
      const filas = (
        (data ?? []) as unknown as Array<{
          fecha: string;
          created_at: string;
          monto_anterior: number | string | null;
          monto_nuevo: number | string | null;
          fondo: unknown;
        }>
      )
        .filter(
          (c) =>
            (!tramo.anterior || !saldadoPorReposicion(c, tramo.anterior)) &&
            (!tramo.reposicion || saldadoPorReposicion(c, tramo.reposicion)),
        )
        .sort((a, b) =>
          a.fecha !== b.fecha
            ? a.fecha < b.fecha
              ? -1
              : 1
            : a.created_at < b.created_at
              ? -1
              : 1,
        );
      return filas.map((c) => {
        const dueno = nombreEmbed(
          unwrapEmbed<{ usuario?: unknown }>(c.fondo)?.usuario,
        );
        const delta = deltaCambioFondo({
          fondo_anterior: c.monto_anterior,
          fondo_nuevo: c.monto_nuevo,
        });
        const que =
          delta > 0
            ? `aumento de fondo de ${montoTexto(delta)}`
            : delta < 0
              ? `reducción de fondo de ${montoTexto(-delta)}`
              : 'cambio de fondo';
        return `El ${fechaDmy(c.fecha)} cambió el fondo de ${dueno ?? 'una caja vinculada'}: ${textoCambioFondo(c.monto_anterior, c.monto_nuevo).toLowerCase()} (${que}). Esa parte de lo entregado a su caja no es reembolso de gastos.`;
      });
    } catch (err) {
      this.logger.warn(
        `Caja chica: Excel sin el aviso de cambios de fondo de las cajas vinculadas: ${err instanceof Error ? err.message : String(err)}`,
      );
      return [];
    }
  }

  /** Comprobante, facturación, matrícula y quién/cuándo capturó, por id. */
  private async extrasDeGastos(
    ids: string[],
  ): Promise<Map<string, ExtraGastoXlsx>> {
    const out = new Map<string, ExtraGastoXlsx>();
    const unicos = [...new Set(ids)];
    for (let i = 0; i < unicos.length; i += LOTE_IDS) {
      const { data, error } = await this.supabase.service
        .from('gasto')
        .select(GASTO_XLSX_COLS)
        .in('id', unicos.slice(i, i + LOTE_IDS));
      // Un Excel a medias sería peor que un error: el reporte es la prueba
      // de lo que se repuso.
      if (error) throw new Error(error.message);
      for (const g of (data ?? []) as Array<Record<string, unknown>>) {
        const aeronave = unwrapEmbed<{ matricula?: unknown }>(g.aeronave);
        out.set(g.id as string, {
          estatus_comprobante: (g.estatus_comprobante as string | null) ?? null,
          estatus_facturacion: (g.estatus_facturacion as string | null) ?? null,
          matricula:
            typeof aeronave?.matricula === 'string' ? aeronave.matricula : null,
          capturo: nombreEmbed(g.creador),
          capturado_en: (g.capturado_en as string | null) ?? null,
          created_at: (g.created_at as string | null) ?? null,
        });
      }
    }
    return out;
  }
}
