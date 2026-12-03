import { cierreMesDisponible } from '../../common/cierre-mes-disponible.util';
import { colPeriodoContable } from '../../common/filtro-periodo-contable.util';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { reservaVigenciaDisponible } from '../../common/reserva-overhaul.lector';
import {
  COLS_RESERVA_VIGENCIA,
  MENSAJE_RESERVA_FECHA_INVALIDA,
  MENSAJE_RESERVA_TARIFA_INVALIDA,
  MENSAJE_RESERVA_UNICA_TARIFA,
  MENSAJE_RESERVA_VIGENCIA_NO_DISPONIBLE,
  MENSAJE_RESERVA_VIGENCIA_NO_EXISTE,
  MIGRACION_RESERVA_VIGENCIA,
  RESERVA_DESDE_SIEMPRE,
  RESERVA_TARIFA_MAX_USD_HR,
  TABLA_RESERVA_VIGENCIA,
  esDiaReal,
  validarVigenciaReserva,
  vigenciasParaFicha,
  type ReservaVigenciaFila,
  type VigenciaReserva,
} from '../../common/reserva-overhaul.util';
import { avisarCambioUtilidadesSocios } from '../../common/utilidades-socios-bus';
import { categoriaFueraDelAvion } from '../../common/categoria-gasto.util';
import { esAdministracion, finanzasParaRol } from '../../common/roles.util';
import type { Rol } from '../../common/types/auth.types';
// PROPIETARIOS (19-oct-2026, invariante 95): fechas de pared, textos y el
// plan de sustitución viven en la regla pura; aquí solo se lee y escribe.
import {
  CODIGO_PROPIETARIO,
  MENSAJE_FECHA_INVALIDA,
  MENSAJE_PROPIETARIO_NO_EXISTE,
  MENSAJE_USUARIO_NO_EXISTE,
  diaDeDate,
  errorVigencia,
  esDia,
  excesoPorcentaje,
  mensajeHastaAntesDelInicio,
  mensajeSumaExcede,
  planSustitucion,
  type VigenciaPct,
} from './propietarios.util';
// AFAC POR VUELO (16-oct-2026, invariante 90): un PERMISO marcado «Pago de
// AFAC» lo paga VuelaTour ⇒ fuera de las finanzas del avión.
import {
  afacRealDisponible,
  colPagoAfac,
} from '../../common/afac-real-disponible.util';
import { esPagoAfac } from '../../common/afac-real.util';
import {
  corteTs,
  esAntesDelInicio,
  inicioOficialDe,
  pisoDia,
} from '../../common/inicio-oficial.util';
import { ConfiguracionService } from '../configuracion/configuracion.service';
import { SupabaseService } from '../supabase/supabase.service';
import { ExpirationsService } from '../expirations/expirations.service';
import { PyservicesService } from '../pyservices/pyservices.service';
import {
  horasVivasComponente,
  tiempoPlaneador,
} from '../../common/horas-componente.util';
import { columnaOpcional } from '../../common/columna-opcional.util';
import { combustibleAeronaveDisponible } from '../../common/combustible-disponible.util';
import { COMBUSTIBLE_DEFAULT } from '../../common/combustible.util';
import {
  MANT_HITO_COLS,
  TOLERANCIA_HITO_HR,
  hitoAnclado,
  hitoPendienteDeOrden,
  ordenAbiertaDelHito,
  type MantenimientoHitoRow,
} from '../../common/servicio-hito.util';
import { aplicarCas, conflictoVersion } from '../../common/version-cas.util';
import { clientRequestIdEnUso } from '../../common/client-request-id.util';
import { SEGUNDOS_URL_MINIATURA } from '../../common/url-firmada.util';
import { razonPolizaVencida } from '../../common/poliza-vencida.util';
import {
  construirTiras,
  resolverTirasSolicitadas,
  type FilaBaseBitacora,
} from './bitacora-tiras.util';
import {
  agruparPorAeronave,
  armarServicioFila,
  type MantenimientoServicioRow,
} from './servicio-flota.util';
import type { ListAeronavesQuery } from './dto/list-aeronaves.query';
import type { CreateAeronaveDto } from './dto/create-aeronave.dto';
import type { UpdateAeronaveDto } from './dto/update-aeronave.dto';
import type {
  CreateAeronaveSocioDto,
  UpdateAeronaveSocioDto,
} from './dto/upsert-aeronave-socio.dto';
import type {
  CreateAeronaveImagenDto,
  UpdateAeronaveImagenDto,
} from './dto/aeronave-imagen.dto';
import type {
  CreateAeronaveSeguroDto,
  UpdateAeronaveSeguroDto,
} from './dto/upsert-aeronave-seguro.dto';
import type {
  CreateDiscrepanciaDto,
  UpdateDiscrepanciaDto,
} from './dto/upsert-aeronave-discrepancia.dto';

const AERONAVE_COLS =
  'id, matricula, modelo, pais_registro, num_motores, velocidad_crucero_kts, asientos, motor_hp, caracteristicas, tarifa_hora_pub_usd, tarifa_hora_broker_usd, reserva_overhaul_hr_usd, permiso_afac_usd_hr, color_calendario, ubicacion_base, activa, notas, servicio_intervalos, servicio_horas_base, planeador_horas_base, planeador_taco_ref, created_at, updated_at';

const ETAPA_COLS = 'id, intervalo_hr, nombre, tareas';

/**
 * Columnas de `mantenimiento` que necesita el bloque `servicio` del listado:
 * las del dedupe del hito (`MANT_HITO_COLS`, para la orden abierta y el hito
 * pendiente; desde el 27-oct-2026 ya trae `motor_id`/`helice_id`, que dejan
 * FUERA los overhauls de componente —ese taller es del motor, no de la
 * célula—) más las del ÚLTIMO servicio: `descripcion` cuando la fila no trae
 * etapa.
 */
const MANT_SERVICIO_COLS = `${MANT_HITO_COLS}, aeronave_id, descripcion`;

const SEGURO_COLS =
  'id, aeronave_id, aseguradora, num_poliza, cobertura, suma_asegurada_usd, prima_usd, vigente_desde, vigente_hasta, archivo_url, notas, created_at, updated_at';

const DISCREPANCIA_COLS =
  'id, aeronave_id, vuelo_id, descripcion, severidad, estado, reportado_por, fecha_reporte, resolucion, fecha_resolucion, resuelto_por, notas, created_at, updated_at';

/** Índice único parcial de `aeronave_discrepancia.client_request_id`. */
const UQ_DISCREPANCIA_CLIENT_REQUEST = 'uq_discrepancia_client_request';

const IMAGEN_COLS =
  'id, aeronave_id, storage_path, url, alt_text, orden, es_principal, etiqueta, size_bytes, content_type, created_at, updated_at';

const IMAGENES_BUCKET = 'aeronave-imagenes';

// PROPIETARIOS (19-oct-2026, invariante 95): una fila de `aeronave_socio`
// con el nombre del socio para los textos de los 400/404.
const OWNER_COLS =
  'id, aeronave_id, socio_id, porcentaje, vigente_desde, vigente_hasta, notas, usuario:socio_id(nombre)';

export interface OwnerRow {
  id: string;
  aeronave_id: string;
  socio_id: string;
  porcentaje: string | number;
  vigente_desde: string;
  vigente_hasta: string | null;
  notas: string | null;
  /** Nombre del socio (el embed; «Socio» si el usuario ya no existe). */
  nombre: string;
}

/** PostgREST puede devolver el embed como objeto o como arreglo de uno. */
function filaOwner(x: Record<string, unknown>): OwnerRow {
  const u = x.usuario as { nombre?: unknown } | { nombre?: unknown }[] | null;
  const uno = Array.isArray(u) ? (u[0] ?? null) : (u ?? null);
  const nombre =
    typeof uno?.nombre === 'string' && uno.nombre.trim() ? uno.nombre : 'Socio';
  const desde = x.vigente_desde as string;
  const hasta = (x.vigente_hasta as string | null | undefined) ?? null;
  return {
    id: String(x.id),
    aeronave_id: String(x.aeronave_id),
    socio_id: String(x.socio_id),
    porcentaje: x.porcentaje as string | number,
    vigente_desde: desde.slice(0, 10),
    vigente_hasta: hasta === null ? null : hasta.slice(0, 10),
    notas: (x.notas as string | null) ?? null,
    nombre,
  };
}

@Injectable()
export class AircraftService {
  private readonly logger = new Logger(AircraftService.name);

  constructor(
    private readonly supabase: SupabaseService,
    private readonly expirations: ExpirationsService,
    private readonly pyservices: PyservicesService,
    // INICIO OFICIAL (16-oct-2026, invariante 86): SOLO `metrics.finanzas`
    // y `combustible-mensual`. @Optional y ÚLTIMO (specs por posición).
    @Optional()
    private readonly configuracion?: ConfiguracionService,
  ) {}

  /**
   * Métricas operativas del avión para el expediente:
   *  - airworthiness ("apto para volar"): documentos críticos vencidos +
   *    servicio en taller + componentes con TBO agotado.
   *  - utilización: horas voladas y # de vuelos (mes / año / total).
   *  - finanzas: ingresos cobrados vs gastos por moneda.
   */
  async aircraftMetrics(id: string, rol?: Rol) {
    const aeronave = await this.findById(id);
    // Cortes de mes/año SIEMPRE en hora Cancún (regla del repo): con Date.UTC
    // un vuelo de las 7–11pm Cancún del último día del mes caía al mes
    // siguiente. Se normaliza a ISO UTC para comparar contra timestamptz.
    const [yyyy, mm] = this.hoyCancun().split('-');
    // INICIO OFICIAL (invariante 86): piso en `finanzas` (cobros por
    // `vuelo.fecha_vuelo`, gastos por `fecha_gasto`) y — auditoría 16-oct
    // (0.0.85) — en el arranque del AÑO/MES de la utilización:
    // `startYear = max(1-ene, corte)` (aditivo `anio_desde`). `horas_total`,
    // `vuelos_total`, el horómetro, motores y hélices NO (horas de vida).
    const inicioFinanzas = await inicioOficialDe(this.configuracion);
    const corteInicio = inicioFinanzas
      ? new Date(corteTs(inicioFinanzas)).toISOString()
      : null;
    const conPiso = (iso: string) =>
      corteInicio && corteInicio > iso ? corteInicio : iso;
    const startMonth = conPiso(
      new Date(`${yyyy}-${mm}-01T00:00:00-05:00`).toISOString(),
    );
    const startYearCalendario = new Date(
      `${yyyy}-01-01T00:00:00-05:00`,
    ).toISOString();
    const startYear = conPiso(startYearCalendario);
    // null = el año cuenta desde el 1-ene (como 0.0.84).
    const anioDesde = startYear !== startYearCalendario ? inicioFinanzas : null;
    // CIERRE DE MES (16-oct-2026, invariante 89): el dinero del avión por
    // periodo va por el mes CONTABLE del vuelo; sin la migración,
    // `fecha_vuelo` (0.0.87).
    const contable = await cierreMesDisponible(this.supabase.service);
    let cobrosQ = this.supabase.service
      .from('cobro_vuelo')
      .select(
        contable
          ? 'monto, moneda, vuelo:vuelo_id!inner(aeronave_id, estado, fecha_vuelo, fecha_contable)'
          : 'monto, moneda, vuelo:vuelo_id!inner(aeronave_id, estado, fecha_vuelo)',
      )
      .eq('vuelo.aeronave_id', id)
      .neq('vuelo.estado', 'CANCELADO');
    // `categoria`: LA CATEGORÍA DE EMPRESA MANDA SOBRE EL AVIÓN
    // (11-sep-2026) — se filtra abajo, en memoria, para no depender de un
    // `not.in` de PostgREST que además descartaría una categoría nula.
    let gastosQ = this.supabase.service
      .from('gasto')
      .select(
        `monto, moneda, categoria${colPagoAfac(
          await afacRealDisponible(this.supabase.service),
        )}` as 'monto, moneda, categoria',
      )
      .eq('aeronave_id', id);
    if (inicioFinanzas) {
      cobrosQ = cobrosQ.gte(
        colPeriodoContable(contable, 'vuelo'),
        corteTs(inicioFinanzas),
      );
      gastosQ = gastosQ.gte('fecha_gasto', inicioFinanzas);
    }

    const [
      motorsRes,
      helicesMetRes,
      segurosMetRes,
      mantsRes,
      blocking,
      escalas,
      cobrosRes,
      gastosRes,
      squawksRes,
      enVueloRes,
    ] = await Promise.all([
      this.supabase.service
        .from('motor')
        .select(
          'posicion, numero_serie, horas_totales, turm, tso_base, tbo_horas, aeronave_horas_ref',
        )
        .eq('aeronave_id', id),
      // Las hélices también agotan TBO (llevan turm desde ago 2026): antes el
      // semáforo solo revisaba motores y una hélice vencida quedaba en verde.
      this.supabase.service
        .from('helice')
        .select(
          'posicion, numero_serie, horas_totales, turm, tso_base, tbo_horas, aeronave_horas_ref',
        )
        .eq('aeronave_id', id),
      this.supabase.service
        .from('aeronave_seguro')
        .select('vigente_hasta')
        .eq('aeronave_id', id),
      // Mantenimientos del avión: de aquí salen DOS cosas que antes se leían
      // por separado — el semáforo "en taller" y la ORDEN que cubre el
      // próximo hito de servicio (`proximo_servicio.orden`, 20-sep-2026).
      // Una sola lectura con las columnas del criterio canónico
      // (`servicio-hito.util`): el dedupe del check y esta tarjeta tienen que
      // decidir con EXACTAMENTE los mismos datos.
      this.supabase.service
        .from('mantenimiento')
        .select(MANT_HITO_COLS)
        .eq('aeronave_id', id),
      this.expirations.findBlockingExpirations({ aeronaveId: id }),
      // Asignación por tramo (misma regla que horasVoladas/currentHobbs):
      // filtrar solo por vuelo.aeronave_id atribuía horas de tramos volados
      // en OTRO avión (redondos con ida/regreso en aviones distintos).
      this.escalasDelAvion(
        id,
        'taco_salida, taco_llegada, vuelo:vuelo_id!inner(id, aeronave_id, fecha_vuelo, estado)',
      ),
      cobrosQ,
      gastosQ,
      // Squawk ALTA sin resolver = avión no apto — MISMO criterio que el
      // candado de asignación (flights.service.validateAssignTargets):
      // BAJA/MEDIA no bloquean.
      this.supabase.service
        .from('aeronave_discrepancia')
        .select('id, descripcion')
        .eq('aeronave_id', id)
        .neq('estado', 'RESUELTA')
        .eq('severidad', 'ALTA'),
      this.supabase.service
        .from('vuelo')
        .select('id')
        .eq('aeronave_id', id)
        .eq('estado', 'EN_VUELO')
        .limit(1),
    ]);
    if (motorsRes.error) throw new Error(motorsRes.error.message);
    if (helicesMetRes.error) throw new Error(helicesMetRes.error.message);
    if (segurosMetRes.error) throw new Error(segurosMetRes.error.message);
    if (mantsRes.error) throw new Error(mantsRes.error.message);
    if (cobrosRes.error) throw new Error(cobrosRes.error.message);
    if (gastosRes.error) throw new Error(gastosRes.error.message);
    if (squawksRes.error) throw new Error(squawksRes.error.message);
    if (enVueloRes.error) throw new Error(enVueloRes.error.message);

    const mantenimientos = (mantsRes.data ??
      []) as unknown as MantenimientoHitoRow[];
    const enTaller = mantenimientos.some((m) => m.estado === 'EN_TALLER');

    // Utilización: suma de horas (taco_llegada - taco_salida) y # de vuelos.
    let horasTotal = 0;
    let horasMes = 0;
    let horasAnio = 0;
    // Último horómetro conocido (horas de vida vivas); null = sin tacos aún.
    let maxHobbs: number | null = null;
    const vuelosTotal = new Set<string>();
    const vuelosMes = new Set<string>();
    const vuelosAnio = new Set<string>();
    for (const e of escalas) {
      if (e.taco_salida != null)
        maxHobbs = Math.max(maxHobbs ?? 0, Number(e.taco_salida));
      if (e.taco_llegada != null)
        maxHobbs = Math.max(maxHobbs ?? 0, Number(e.taco_llegada));
      if (e.taco_salida == null || e.taco_llegada == null) continue;
      const h = Number(e.taco_llegada) - Number(e.taco_salida);
      const v = e.vuelo as { id: string; fecha_vuelo: string | null };
      horasTotal += h;
      vuelosTotal.add(v.id);
      if (v.fecha_vuelo) {
        const f = new Date(v.fecha_vuelo).toISOString();
        if (f >= startYear) {
          horasAnio += h;
          vuelosAnio.add(v.id);
        }
        if (f >= startMonth) {
          horasMes += h;
          vuelosMes.add(v.id);
        }
      }
    }

    // Componentes con overhaul agotado (TBO), usando horas de vida VIVAS.
    // Motores Y hélices: ambos vencen TBO y ambos ponen el avión NO APTO.
    const componentesVencidos = [
      ...(motorsRes.data ?? []).map((m: Record<string, unknown>) => ({
        tipo: 'Motor',
        posicion: m.posicion as string,
        numero_serie: m.numero_serie as string,
        restantes:
          this.componenteEstado(m, maxHobbs ?? 0, true).tbo_restante ?? 1,
      })),
      ...(helicesMetRes.data ?? []).map((h: Record<string, unknown>) => ({
        tipo: 'Hélice',
        posicion: h.posicion as string,
        numero_serie: h.numero_serie as string,
        restantes:
          this.componenteEstado(h, maxHobbs ?? 0, true).tbo_restante ?? 1,
      })),
    ].filter((c) => c.restantes <= 0);

    // Póliza de seguro: si el avión tiene pólizas y TODAS vencieron, no
    // está asegurado (misma regla que el listado).
    const hoyPoliza = this.hoyCancun();
    const ultimaVigencia = (segurosMetRes.data ?? [])
      .map((s) => (s.vigente_hasta as string | null) ?? '')
      .sort()
      .at(-1);
    const polizaVencida = !!ultimaVigencia && ultimaVigencia < hoyPoliza;

    // Discrepancias (squawks) ALTA sin resolver: bloquean el apto igual que
    // bloquean asignar el avión a un vuelo.
    const discrepanciasAltas = (
      (squawksRes.data ?? []) as Array<Record<string, unknown>>
    ).map((s) => ({
      id: s.id as string,
      descripcion: ((s.descripcion as string | null) ?? '').slice(0, 60),
    }));

    // Finanzas por moneda: ingresos cobrados vs gastos.
    const byMoneda = new Map<string, { ingresos: number; gastos: number }>();
    const bump = (
      moneda: string,
      key: 'ingresos' | 'gastos',
      monto: number,
    ) => {
      const cur = byMoneda.get(moneda) ?? { ingresos: 0, gastos: 0 };
      cur[key] += monto;
      byMoneda.set(moneda, cur);
    };
    for (const c of (cobrosRes.data ?? []) as Array<Record<string, unknown>>) {
      bump(c.moneda as string, 'ingresos', Number(c.monto));
    }
    for (const g of (gastosRes.data ?? []) as Array<Record<string, unknown>>) {
      // LA CATEGORÍA DE EMPRESA MANDA SOBRE EL AVIÓN (cliente, 11-sep-2026 —
      // fuente única `categoriaEsDeEmpresa`, la MISMA del balance, el
      // reparto a socios, el Libro Dinero y el tablero): OTRO, NOMINA,
      // GASOLINA, FIJO y VISITA son gasto de VuelaTour aunque estén sellados
      // a esta matrícula. Sin este filtro, la ficha del avión pintaba una
      // utilidad que su propio balance ya no reconocía. COMISION_VENDEDOR
      // (28-sep-2026, invariante 31) tampoco: el pago al vendedor vive en
      // «otros movimientos» del general (`categoriaFueraDelAvion`).
      if (categoriaFueraDelAvion(g.categoria as string | null)) continue;
      // Pago de AFAC marcado (invariante 90): lo paga VuelaTour.
      if (esPagoAfac(g)) continue;
      bump(g.moneda as string, 'gastos', Number(g.monto));
    }
    const finanzas = [...byMoneda.entries()].map(([moneda, v]) => ({
      moneda,
      ingresos: v.ingresos,
      gastos: v.gastos,
      utilidad: v.ingresos - v.gastos,
    }));

    // Razones dinámicas del semáforo (el panel las pinta tal cual).
    const razones: string[] = [];
    if (enTaller) razones.push('Servicio en taller');
    for (const b of blocking)
      razones.push(`Documento vencido: ${b.tipo_nombre}`);
    for (const c of componentesVencidos)
      razones.push(`TBO agotado: ${c.tipo} ${c.posicion} (${c.numero_serie})`);
    for (const s of discrepanciasAltas)
      razones.push(`Discrepancia ALTA sin resolver: ${s.descripcion}`);
    if (polizaVencida && ultimaVigencia) {
      // La razón dice DÓNDE se corrige (0.0.156, caso XA-VGV): el seguro
      // vive en dos lugares de la ficha y solo se había renovado uno. La
      // lectura extra corre SOLO con la póliza vencida.
      const documentos = await this.documentoSeguroDe([id]);
      razones.push(
        razonPolizaVencida({
          vigenteHasta: ultimaVigencia,
          hoy: hoyPoliza,
          documentoSeguroVence: documentos.get(id) ?? null,
        }),
      );
    }

    // Próximo servicio por horas: MISMA regla que tacometroHistorial
    // (this.proximoServicio sobre el programa cíclico del avión), enriquecida
    // con las tareas de la(s) etapa(s) del hito.
    const intervalos = ((aeronave.servicio_intervalos as unknown[]) ?? []).map(
      Number,
    );
    const baseServicio = Number(aeronave.servicio_horas_base ?? 0);
    const [etapasServicio, avisoAutomatico] = await Promise.all([
      this.etapasDeServicio(id),
      this.avisoAutomaticoServicio(),
    ]);
    // Con los mantenimientos (invariante 108, 27-oct-2026): una orden ABIERTA
    // cuyo hito ya se alcanzó SOSTIENE el próximo servicio (`faltan_hr`
    // negativo) hasta que se marque COMPLETADO — el programa no brinca.
    const prox = this.proximoServicioDetallado(
      intervalos,
      baseServicio,
      maxHobbs ?? 0,
      etapasServicio,
      mantenimientos,
    );

    return {
      airworthiness: {
        apto: razones.length === 0,
        documentos_vencidos: blocking,
        en_taller: enTaller,
        componentes_vencidos: componentesVencidos,
        discrepancias_altas: discrepanciasAltas,
        poliza_vencida: polizaVencida,
        razones,
      },
      // Estado de HOY (contrato acordado con el panel: estos nombres exactos).
      horas_actuales: maxHobbs != null ? Number(maxHobbs.toFixed(1)) : null,
      tiempo_total_planeador:
        maxHobbs != null ? this.tiempoTotalPlaneador(aeronave, maxHobbs) : null,
      en_vuelo: (enVueloRes.data ?? []).length > 0,
      proximo_servicio: prox
        ? {
            titulo: prox.nombre ?? `Servicio de ${prox.intervalo} hr`,
            horas_objetivo: prox.a_las,
            faltan_hr: prox.faltan,
            tareas: prox.tareas,
            // ADITIVO (20-sep-2026, pedido de Porfirio): la tarjeta decía
            // "faltan 9.8 h" y nada más, y parecía que el aviso era solo
            // ENUNCIATIVO. Con `orden` el panel puede decir si la orden ya
            // existe y en qué va ("falta confirmar fecha" / "en taller").
            // MISMO criterio que el dedupe del programa automático
            // (`servicio-hito.util`): null = el hito todavía no tiene orden.
            orden: ordenAbiertaDelHito(mantenimientos, prox),
            // ADITIVO: ¿el programa automático está encendido y con qué
            // margen? Sin esto el panel prometía «se genera sola» aunque la
            // regla estuviera apagada, y daba por hecho un umbral de 10 h.
            aviso_automatico: avisoAutomatico,
          }
        : null,
      // Distingue "sin programa capturado" de "sin datos": sin esto el KPI
      // mostraba "—" y nadie notaba que el avión no se vigila por horas.
      programa_configurado: intervalos.length > 0,
      utilizacion: {
        horas_total: Number(horasTotal.toFixed(1)),
        horas_mes: Number(horasMes.toFixed(1)),
        horas_anio: Number(horasAnio.toFixed(1)),
        vuelos_total: vuelosTotal.size,
        vuelos_mes: vuelosMes.size,
        vuelos_anio: vuelosAnio.size,
      },
      // ADMINISTRACIÓN (6-nov-2026, invariante 122): solo los gastos — lo
      // cobrado y la utilidad van en null y `finanzas_solo_gastos` lo dice.
      finanzas: finanzasParaRol(finanzas, rol),
      finanzas_solo_gastos: esAdministracion(rol),
      // ADITIVO (invariante 86): desde cuándo suman las finanzas (null = de
      // por vida, como 0.0.83).
      finanzas_desde: inicioFinanzas,
      // ADITIVO (0.0.85): desde cuándo cuentan `horas_anio`/`vuelos_anio`
      // («desde 1-sep-2026»); null = desde el 1-ene (año completo).
      anio_desde: anioDesde,
    };
  }

  /**
   * Histórico de tacómetros de una aeronave + horas actuales (último Hobbs) y el
   * próximo servicio por horas según su programa (secuencia de intervalos).
   */
  async tacometroHistorial(id: string) {
    const aeronave = await this.findById(id);
    // Asignación por tramo (regla de escalasDelAvion): filtrar solo por
    // vuelo.aeronave_id mostraba tacos de tramos volados en OTRO avión y
    // omitía tramos asignados a este. Se conserva el filtro original
    // taco_salida != null (aquí, porque el helper no filtra por columnas).
    const rows = (
      await this.escalasDelAvion(
        id,
        'id, origen_iata, destino_iata, taco_salida, taco_llegada, hora_salida, hora_llegada, fecha_salida_plan, foto_taco_salida_url, foto_taco_llegada_url, taco_salida_obs, taco_llegada_obs, taco_obs_updated_by, taco_obs_updated_at, vuelo:vuelo_id!inner(id, folio, fecha_vuelo, aeronave_id, estado)',
      )
    ).filter((e) => e.taco_salida != null);

    // Autores de las observaciones de taco (una consulta de nombres).
    const obsAutores = new Map<string, string>();
    {
      const ids = [
        ...new Set(
          rows
            .map((e) => e.taco_obs_updated_by as string | null)
            .filter((x): x is string => !!x),
        ),
      ];
      if (ids.length > 0) {
        const { data: usuarios } = await this.supabase.service
          .from('usuario')
          .select('id, nombre')
          .in('id', ids);
        for (const u of usuarios ?? []) {
          obsAutores.set(u.id as string, (u.nombre as string) ?? 'equipo');
        }
      }
    }

    let horasActuales = 0;
    for (const e of rows) {
      for (const v of [e.taco_salida, e.taco_llegada]) {
        if (v != null) horasActuales = Math.max(horasActuales, Number(v));
      }
    }

    // Firma las fotos del tacómetro (bucket privado taco-fotos) para verlas en
    // el panel admin desde el histórico.
    const fotoPaths: string[] = [];
    for (const e of rows) {
      if (e.foto_taco_salida_url)
        fotoPaths.push(e.foto_taco_salida_url as string);
      if (e.foto_taco_llegada_url)
        fotoPaths.push(e.foto_taco_llegada_url as string);
    }
    // 8 h (1-oct-2026): la tarjeta de tacómetros del avión se queda abierta
    // en la oficina; con 1 h las miniaturas salían rotas al vencer la firma.
    const firmadas: Record<string, string> = {};
    if (fotoPaths.length > 0) {
      const { data: signed } = await this.supabase.service.storage
        .from('taco-fotos')
        .createSignedUrls(fotoPaths, SEGUNDOS_URL_MINIATURA);
      for (const s of signed ?? []) {
        if (s.signedUrl && s.path) firmadas[s.path] = s.signedUrl;
      }
    }

    const items = rows
      .map((e) => {
        const v = e.vuelo as {
          id?: string;
          folio?: number;
          fecha_vuelo?: string | null;
        };
        const s = e.taco_salida == null ? null : Number(e.taco_salida);
        const l = e.taco_llegada == null ? null : Number(e.taco_llegada);
        return {
          escala_id: e.id as string,
          // El folio en el panel enlaza al detalle del vuelo.
          vuelo_id: v.id ?? null,
          folio: v.folio ?? null,
          // Fecha OPERATIVA del tramo (plan del tramo o fecha del vuelo).
          // hora_salida es el momento del TECLAZO: capturar tarde los tacos
          // de un vuelo viejo (caso #59, cerrado el 7 ago siendo del 20 jul)
          // fechaba la fila como de hoy y el avión "volaba" sin vuelo.
          fecha:
            (e.fecha_salida_plan as string | null) ??
            v.fecha_vuelo ??
            (e.hora_salida as string | null) ??
            null,
          ruta: `${e.origen_iata as string} → ${e.destino_iata as string}`,
          taco_salida: s,
          taco_llegada: l,
          horas: s != null && l != null ? Number((l - s).toFixed(1)) : null,
          foto_salida_url: e.foto_taco_salida_url
            ? (firmadas[e.foto_taco_salida_url as string] ?? null)
            : null,
          foto_llegada_url: e.foto_taco_llegada_url
            ? (firmadas[e.foto_taco_llegada_url as string] ?? null)
            : null,
          // Observaciones del equipo (Tacómetros en vivo): el histórico las
          // muestra con quién y cuándo; el Excel del balance las pinta en
          // ámbar con nota en la celda.
          taco_salida_obs: (e.taco_salida_obs as string | null) ?? null,
          taco_llegada_obs: (e.taco_llegada_obs as string | null) ?? null,
          taco_obs_por: e.taco_obs_updated_by
            ? (obsAutores.get(e.taco_obs_updated_by as string) ?? null)
            : null,
          taco_obs_fecha: e.taco_obs_updated_at
            ? String(e.taco_obs_updated_at).slice(0, 10)
            : null,
        };
      })
      .sort((a, b) => {
        const fa = a.fecha ? Date.parse(a.fecha) : 0;
        const fb = b.fecha ? Date.parse(b.fecha) : 0;
        if (fb !== fa) return fb - fa;
        return Number(b.taco_salida ?? 0) - Number(a.taco_salida ?? 0);
      });

    // INICIO OFICIAL (invariante 86, auditoría 16-oct-2026, 0.0.85): el
    // histórico NO lista filas anteriores al inicio. `horas_actuales`,
    // componentes y próximo servicio salen del arreglo COMPLETO (arriba y
    // abajo, sin cambio). El aditivo `saldo_inicial` = la ÚLTIMA fila previa
    // en ESTE orden (la siguiente, más vieja, a la última visible): el panel
    // pinta «Saldo inicial al 1-sep-2026» y valida el salto de cadena de la
    // primera fila visible contra su `taco` (antes lo hacía contra esa fila).
    const inicioHist = await inicioOficialDe(this.configuracion);
    const previas = inicioHist
      ? items.filter((it) => esAntesDelInicio(it.fecha, inicioHist))
      : [];
    const historialVisible =
      previas.length > 0
        ? items.filter((it) => !esAntesDelInicio(it.fecha, inicioHist))
        : items;
    const saldoInicialTaco =
      inicioHist && previas.length > 0
        ? { fecha: inicioHist, taco: previas[0].taco_llegada }
        : null;

    const intervalos = ((aeronave.servicio_intervalos as unknown[]) ?? []).map(
      Number,
    );
    const base = Number(aeronave.servicio_horas_base ?? 0);
    const [etapas, avisoAutomatico] = await Promise.all([
      this.etapasDeServicio(id),
      this.avisoAutomaticoServicio(),
    ]);

    // Motores y hélices con horas de vida vivas + estatus de overhaul (TBO),
    // y las órdenes de mantenimiento (para `proximo_servicio.orden`).
    const [motoresRes, helicesRes, mantsRes] = await Promise.all([
      this.supabase.service
        .from('motor')
        .select(
          'id, posicion, numero_serie, horas_totales, turm, tso_base, tbo_horas, aeronave_horas_ref',
        )
        .eq('aeronave_id', id)
        .order('posicion'),
      this.supabase.service
        .from('helice')
        .select(
          'id, posicion, numero_serie, horas_totales, turm, tso_base, tbo_horas, aeronave_horas_ref',
        )
        .eq('aeronave_id', id)
        .order('posicion'),
      this.supabase.service
        .from('mantenimiento')
        .select(MANT_HITO_COLS)
        .eq('aeronave_id', id),
    ]);
    const componentes = [
      ...(motoresRes.data ?? []).map((m) => ({
        id: m.id as string,
        tipo: 'MOTOR' as const,
        posicion: m.posicion as string,
        numero_serie: m.numero_serie as string,
        ...this.componenteEstado(m, horasActuales, true),
        tbo_horas: m.tbo_horas != null ? Number(m.tbo_horas) : null,
      })),
      // Las hélices también llevan TURM desde ago 2026: con conTurm=false el
      // TSO caía al respaldo "horas de vida" y la app del mecánico mostraba
      // un "restantes a overhaul" distinto al del panel.
      ...(helicesRes.data ?? []).map((h) => ({
        id: h.id as string,
        tipo: 'HELICE' as const,
        posicion: h.posicion as string,
        numero_serie: h.numero_serie as string,
        ...this.componenteEstado(h, horasActuales, true),
        tbo_horas: h.tbo_horas != null ? Number(h.tbo_horas) : null,
      })),
    ];

    // MISMA fuente que el KPI, con las mismas órdenes (invariante 108): el
    // hito pendiente de una orden abierta se ve igual en las dos vistas.
    const proxHistorial = this.proximoServicioDetallado(
      intervalos,
      base,
      horasActuales,
      etapas,
      mantsRes.data ?? [],
    );

    return {
      horas_actuales: Number(horasActuales.toFixed(1)),
      // Tiempo TOTAL del planeador (base capturada + delta del taco); con
      // base 0/0 equivale al tacómetro.
      tiempo_total_planeador: this.tiempoTotalPlaneador(
        aeronave,
        horasActuales,
      ),
      planeador_horas_base: Number(aeronave.planeador_horas_base ?? 0),
      planeador_taco_ref: Number(aeronave.planeador_taco_ref ?? 0),
      servicio_intervalos: intervalos,
      servicio_horas_base: base,
      servicio_etapas: etapas,
      // `orden` ADITIVO (20-sep-2026): misma regla y mismo helper que la
      // tarjeta del KPI — el hito no puede "tener orden" en una vista y no
      // tenerla en la otra.
      proximo_servicio: proxHistorial
        ? {
            ...proxHistorial,
            orden: ordenAbiertaDelHito(mantsRes.data ?? [], proxHistorial),
            aviso_automatico: avisoAutomatico,
          }
        : null,
      componentes,
      historial: historialVisible,
      // ADITIVO (0.0.85): `{fecha: inicio, taco: taco_llegada de la última
      // fila previa (null si no la capturaron)}`; null sin inicio o sin
      // filas anteriores (sin renglón sintético).
      saldo_inicial: saldoInicialTaco,
    };
  }

  /**
   * Próximo umbral de servicio. REGLA DEL MECÁNICO (18-ago-2026): cada
   * intervalo del programa es su PROPIO ciclo desde la base — 50 h en
   * base+50k, 100 h en base+100k, 200 h en base+200k — y manda el hito MÁS
   * CERCANO (el intervalo chico es el más restrictivo y JAMÁS se salta).
   * Antes la secuencia se recorría ENCADENADA (base+50, +100, +200 y
   * repetir): el avión "caminaba" 350 h por vuelta y el próximo servicio
   * podía salir a 200 h saltándose los intermedios (caso: horas 2204.7 con
   * base 1700 decía "200 h a las 2400" en vez de "50 h a las 2250").
   * Cuando varios ciclos caen en el MISMO hito, se reporta el intervalo
   * MAYOR (el servicio de 200 h incluye al de 50/100). Null sin programa.
   */
  proximoServicio(intervalos: number[], base: number, horas: number) {
    const ints = [
      ...new Set(
        intervalos.map(Number).filter((n) => Number.isFinite(n) && n > 0),
      ),
    ];
    if (ints.length === 0) return null;
    // Primer múltiplo de cada intervalo ESTRICTAMENTE arriba de `horas`
    // (horas por debajo de la base — base recién editada a futuro — cae al
    // primer hito base+intervalo).
    const r1 = (n: number) => Number(n.toFixed(1));
    let aLas: number | null = null;
    let intervalo = 0;
    for (const int of ints) {
      const pasos =
        horas < base ? 1 : Math.floor((r1(horas) - r1(base)) / int) + 1;
      const hito = r1(base + int * pasos);
      if (aLas == null || hito < aLas - 0.05) {
        aLas = hito;
        intervalo = int;
      } else if (Math.abs(hito - aLas) <= 0.05 && int > intervalo) {
        // Hitos coincidentes: gana la etiqueta del servicio mayor.
        intervalo = int;
      }
    }
    if (aLas == null) return null;
    return {
      a_las: aLas,
      intervalo,
      faltan: r1(aLas - horas),
    };
  }

  /**
   * ¿El programa AUTOMÁTICO de servicio está encendido y con qué margen?
   * (`alerta_config.servicio_horas` — revisión adversaria 20-sep-2026).
   *
   * Viaja en `proximo_servicio.aviso_automatico` para que la tarjeta del
   * panel no prometa lo que no va a pasar: con la regla APAGADA nadie crea la
   * orden (ni el hook del tacómetro, ni el cron de 10 min, ni el diario), y
   * decir «se genera sola en unos minutos» sería repetir la queja de Porfirio
   * («entonces es enunciativa»). El margen también sale de aquí: el panel lo
   * tenía en una constante de 10 h y bajarlo en Configuración lo dejaba
   * mintiendo.
   *
   * `null` = NO se pudo leer: el panel no afirma nada (se comporta como hoy).
   * Sin fila en `alerta_config`, `safe()` salta la regla ⇒ apagada.
   */
  private async avisoAutomaticoServicio(): Promise<{
    activo: boolean;
    umbral_hr: number;
  } | null> {
    try {
      const { data, error } = await this.supabase.service
        .from('alerta_config')
        .select('activa, horas_anticipacion')
        .eq('clave', 'servicio_horas')
        .maybeSingle();
      if (error) return null;
      if (!data) return { activo: false, umbral_hr: 10 };
      const umbral = Number(data.horas_anticipacion ?? 10);
      return {
        activo: data.activa === true,
        umbral_hr: Number.isFinite(umbral) && umbral > 0 ? umbral : 10,
      };
    } catch {
      return null;
    }
  }

  /** Etapas del programa de servicio (intervalo + nombre + tareas). */
  async etapasDeServicio(aeronaveId: string): Promise<
    Array<{
      id: string;
      intervalo_hr: number;
      nombre: string | null;
      tareas: string[];
    }>
  > {
    const { data, error } = await this.supabase.service
      .from('aeronave_servicio_etapa')
      .select(ETAPA_COLS)
      .eq('aeronave_id', aeronaveId)
      .order('intervalo_hr');
    if (error) throw new Error(error.message);
    return (data ?? []).map((e) => ({
      id: e.id as string,
      intervalo_hr: Number(e.intervalo_hr),
      nombre: (e.nombre as string | null) ?? null,
      tareas: (e.tareas as string[] | null) ?? [],
    }));
  }

  /**
   * Próximo servicio ENRIQUECIDO con las tareas de la(s) etapa(s) que caen en
   * ese hito. Regla del mecánico: en hitos coincidentes el servicio mayor
   * incluye a los menores — las tareas se UNEN (menor→mayor, sin duplicados).
   *
   * Con `mantenimientos` EL PROGRAMA NO AVANZA SOLO (invariantes 108 y 138):
   * el próximo servicio se queda en un hito —con `faltan` NEGATIVO («vencido
   * por 4.1 h») si el tacómetro ya lo pasó— hasta que un servicio HECHO lo
   * atienda. Dos candidatos, los dos de `servicio-hito.util` (PURO; ficha,
   * listado y programa automático los leen de ahí):
   *  - el HITO PENDIENTE (`hitoPendienteDeOrden`, 27-oct-2026): una orden
   *    ABIERTA del avión cuyo hito ya se alcanzó; y
   *  - el HITO ANCLADO (`hitoAnclado`, 18-nov-2026): el primer hito del
   *    programa después del último que un servicio hecho dejó atendido,
   *    exista o no su orden (N4142R: sin orden de 4,500, el programa brincaba
   *    a 4,550 en cuanto el tacómetro pasaba las 4,500).
   * Gana el de horas más BAJAS (lo más atrasado primero); a igualdad, el
   * pendiente. Solo sin ninguno de los dos —un avión sin ningún servicio
   * hecho del programa— se recorre el programa cíclico desde el tacómetro,
   * como siempre. Sin el parámetro (llamadas que no tienen las órdenes a la
   * mano) el comportamiento es el histórico.
   */
  proximoServicioDetallado(
    intervalos: number[],
    base: number,
    horas: number,
    etapas: Array<{
      intervalo_hr: number;
      nombre: string | null;
      tareas: string[];
    }>,
    mantenimientos?: readonly MantenimientoHitoRow[],
  ) {
    const r1 = (n: number) => Number(n.toFixed(1));
    if (mantenimientos) {
      const args = { mantenimientos, intervalos, base, horas };
      const pendiente = hitoPendienteDeOrden(args);
      const anclado = hitoAnclado(args);
      const hito =
        pendiente &&
        (!anclado || pendiente.a_las <= anclado.a_las + TOLERANCIA_HITO_HR)
          ? pendiente
          : anclado;
      if (hito) {
        return this.detallarHito(
          {
            a_las: hito.a_las,
            intervalo: hito.intervalo,
            faltan: r1(hito.a_las - horas),
          },
          hito.etapas_incluidas,
          etapas,
        );
      }
    }
    const prox = this.proximoServicio(intervalos, base, horas);
    if (!prox) return null;
    const ints = [
      ...new Set(
        intervalos.map(Number).filter((n) => Number.isFinite(n) && n > 0),
      ),
    ];
    // Todos los intervalos cuyo próximo hito coincide con el hito ganador.
    const incluidos = ints
      .filter((int) => {
        const pasos =
          horas < base ? 1 : Math.floor((r1(horas) - r1(base)) / int) + 1;
        return Math.abs(r1(base + int * pasos) - prox.a_las) <= 0.05;
      })
      .sort((a, b) => a - b);
    return this.detallarHito(prox, incluidos, etapas);
  }

  /** Nombre y checklist del hito: la etapa del intervalo ganador da el nombre
   *  y las tareas de TODAS las etapas incluidas se unen (menor→mayor). */
  private detallarHito(
    prox: { a_las: number; intervalo: number; faltan: number },
    incluidos: number[],
    etapas: Array<{
      intervalo_hr: number;
      nombre: string | null;
      tareas: string[];
    }>,
  ) {
    const tareas: string[] = [];
    for (const int of incluidos) {
      const etapa = etapas.find((e) => Math.abs(e.intervalo_hr - int) <= 0.05);
      for (const t of etapa?.tareas ?? []) {
        if (!tareas.includes(t)) tareas.push(t);
      }
    }
    const etapaGanadora = etapas.find(
      (e) => Math.abs(e.intervalo_hr - prox.intervalo) <= 0.05,
    );
    return {
      ...prox,
      nombre: etapaGanadora?.nombre ?? null,
      etapas_incluidas: incluidos,
      tareas,
    };
  }

  /**
   * Tiempo TOTAL del planeador (célula): horas base capturadas + lo volado
   * desde que el tacómetro marcaba la referencia. Con base/ref en 0 equivale
   * al tacómetro (comportamiento histórico); el taco sigue siendo el eje
   * operativo — esto solo agrega la base real del avión (bitácoras previas).
   */
  tiempoTotalPlaneador(
    aeronave: Record<string, unknown>,
    hobbs: number,
  ): number {
    // Aritmética compartida con la bitácora impresa (horas-componente.util);
    // aquí SIEMPRE con recorte: el "hoy" nunca resta por una ref mal anclada.
    return tiempoPlaneador(aeronave, hobbs, { recortar: true });
  }

  /**
   * Sincroniza las etapas del programa con la tabla y deriva
   * aeronave.servicio_intervalos (columna de lectura para app/alertas/panel).
   * Único camino de escritura del programa: etapas y arreglo jamás divergen.
   */
  private async syncServicioEtapas(
    aeronaveId: string,
    etapas: Array<{ intervalo_hr: number; nombre?: string; tareas?: string[] }>,
    userId: string,
  ): Promise<number[]> {
    // Dedupe por intervalo (el último gana) y orden ascendente.
    const porIntervalo = new Map<
      number,
      { intervalo_hr: number; nombre?: string; tareas?: string[] }
    >();
    for (const e of etapas) {
      const int = Number(Number(e.intervalo_hr).toFixed(2));
      if (Number.isFinite(int) && int > 0) porIntervalo.set(int, e);
    }
    const limpias = [...porIntervalo.values()].sort(
      (a, b) => Number(a.intervalo_hr) - Number(b.intervalo_hr),
    );
    const intervalos = limpias.map((e) => Number(e.intervalo_hr));

    // Borrar etapas que ya no están y upsert de las vigentes.
    const del = this.supabase.service
      .from('aeronave_servicio_etapa')
      .delete()
      .eq('aeronave_id', aeronaveId);
    const { error: delErr } = await (intervalos.length > 0
      ? del.not(
          'intervalo_hr',
          'in',
          `(${intervalos.map((i) => i.toString()).join(',')})`,
        )
      : del);
    if (delErr) throw new Error(delErr.message);

    if (limpias.length > 0) {
      const { error: upErr } = await this.supabase.service
        .from('aeronave_servicio_etapa')
        .upsert(
          limpias.map((e) => ({
            aeronave_id: aeronaveId,
            intervalo_hr: e.intervalo_hr,
            nombre: e.nombre?.trim() || null,
            tareas: (e.tareas ?? [])
              .map((t) => t.trim())
              .filter((t) => t.length > 0),
            updated_by: userId,
          })),
          { onConflict: 'aeronave_id,intervalo_hr' },
        );
      if (upErr) throw new Error(upErr.message);
    }
    return intervalos;
  }

  /**
   * Semáforo APTO/NO APTO en LOTE (para el listado, sin N+1). MISMOS
   * ingredientes que aircraftMetrics: documentos críticos vencidos
   * (aeronave + motores), servicio EN_TALLER, TBO agotado (motores Y
   * hélices) y squawks ALTA sin resolver; más la póliza de seguro vencida
   * (cuando el avión tiene pólizas registradas).
   */
  private async aptitudBulk(
    ids: string[],
    maxTaco: Map<string, number>,
  ): Promise<
    Map<
      string,
      {
        apto: boolean;
        razones: string[];
        /** Discrepancias ALTA sin resolver (conteo, mismo criterio que
         *  validateAssignTargets). */
        squawks_alta: number;
        /** Algún mantenimiento EN_TALLER. */
        en_taller: boolean;
      }
    >
  > {
    const out = new Map<
      string,
      {
        apto: boolean;
        razones: string[];
        squawks_alta: number;
        en_taller: boolean;
      }
    >();
    for (const id of ids)
      out.set(id, {
        apto: true,
        razones: [],
        squawks_alta: 0,
        en_taller: false,
      });
    if (ids.length === 0) return out;

    const hoy = this.hoyCancun();
    const [
      tallerRes,
      squawksRes,
      motoresRes,
      helicesRes,
      segurosRes,
      blocking,
    ] = await Promise.all([
      this.supabase.service
        .from('mantenimiento')
        .select('aeronave_id')
        .in('aeronave_id', ids)
        .eq('estado', 'EN_TALLER'),
      this.supabase.service
        .from('aeronave_discrepancia')
        .select('aeronave_id, descripcion')
        .in('aeronave_id', ids)
        .neq('estado', 'RESUELTA')
        .eq('severidad', 'ALTA'),
      this.supabase.service
        .from('motor')
        .select(
          'aeronave_id, posicion, numero_serie, horas_totales, turm, tso_base, tbo_horas, aeronave_horas_ref',
        )
        .in('aeronave_id', ids),
      this.supabase.service
        .from('helice')
        .select(
          'aeronave_id, posicion, numero_serie, horas_totales, turm, tso_base, tbo_horas, aeronave_horas_ref',
        )
        .in('aeronave_id', ids),
      this.supabase.service
        .from('aeronave_seguro')
        .select('aeronave_id, vigente_hasta')
        .in('aeronave_id', ids),
      this.expirations.findBlockingExpirationsBulk(ids),
    ]);
    if (tallerRes.error) throw new Error(tallerRes.error.message);
    if (squawksRes.error) throw new Error(squawksRes.error.message);
    if (motoresRes.error) throw new Error(motoresRes.error.message);
    if (helicesRes.error) throw new Error(helicesRes.error.message);
    if (segurosRes.error) throw new Error(segurosRes.error.message);

    const marca = (id: string | null | undefined, razon: string) => {
      if (!id) return;
      const s = out.get(id);
      if (!s) return;
      s.apto = false;
      s.razones.push(razon);
    };

    for (const [avionId, docs] of blocking) {
      for (const d of docs)
        marca(avionId, `Documento vencido: ${d.tipo_nombre}`);
    }
    for (const t of tallerRes.data ?? []) {
      const s = out.get(t.aeronave_id as string);
      if (s) s.en_taller = true;
      // Una sola razón de taller aunque haya varios servicios abiertos.
      if (s && !s.razones.includes('Servicio en taller')) {
        marca(t.aeronave_id as string, 'Servicio en taller');
      }
    }
    for (const comp of [
      ...(motoresRes.data ?? []).map((m) => ({ ...m, _tipo: 'Motor' })),
      ...(helicesRes.data ?? []).map((h) => ({ ...h, _tipo: 'Hélice' })),
    ]) {
      const avionId = comp.aeronave_id as string;
      const estado = this.componenteEstado(
        comp,
        maxTaco.get(avionId) ?? 0,
        true,
      );
      if ((estado.tbo_restante ?? 1) <= 0) {
        marca(
          avionId,
          `TBO agotado: ${comp._tipo} ${comp.posicion as string} (${comp.numero_serie as string})`,
        );
      }
    }
    for (const s of squawksRes.data ?? []) {
      const st = out.get(s.aeronave_id as string);
      if (st) st.squawks_alta += 1;
      marca(
        s.aeronave_id as string,
        `Discrepancia ALTA sin resolver: ${((s.descripcion as string | null) ?? '').slice(0, 60)}`,
      );
    }
    // Póliza de seguro: si el avión tiene pólizas y TODAS vencieron, no está
    // asegurado. (El documento crítico "Seguro" de vencimientos también lo
    // cubre cuando se captura ahí; ambas fuentes suman, no se pisan.)
    const vigencias = new Map<string, string>();
    for (const seg of segurosRes.data ?? []) {
      const avionId = seg.aeronave_id as string;
      const hasta = (seg.vigente_hasta as string | null) ?? '';
      if (hasta > (vigencias.get(avionId) ?? '')) vigencias.set(avionId, hasta);
    }
    const polizasVencidas = [...vigencias].filter(
      ([, hasta]) => hasta && hasta < hoy,
    );
    if (polizasVencidas.length > 0) {
      // Misma razón que la ficha (`razonPolizaVencida`, 0.0.156): dice dónde
      // se corrige. UNA lectura para todos, y solo si hay alguna vencida.
      const documentos = await this.documentoSeguroDe(
        polizasVencidas.map(([avionId]) => avionId),
      );
      for (const [avionId, hasta] of polizasVencidas) {
        marca(
          avionId,
          razonPolizaVencida({
            vigenteHasta: hasta,
            hoy,
            documentoSeguroVence: documentos.get(avionId) ?? null,
          }),
        );
      }
    }
    return out;
  }

  // ============ Combustible (5-oct-2026, migración 20261005000001) ============

  /**
   * ¿Existe `aeronave.combustible`? Sonda ÚNICA compartida con `expenses`
   * (`common/combustible-disponible.util`). Sin la migración la flota se lee
   * y se escribe como el 0.0.55: sin el campo.
   */
  private conCombustible(): Promise<boolean> {
    return combustibleAeronaveDisponible(this.supabase.service);
  }

  /**
   * `AERONAVE_COLS` + `combustible` cuando la columna existe (ADITIVO). El
   * tipo se queda en el de `AERONAVE_COLS` a propósito: con un string
   * dinámico supabase-js pierde el tipo de TODA la fila; `combustible` viaja
   * tal cual en la respuesta (nadie del API lo lee de esta fila).
   */
  private async aeronaveCols(): Promise<typeof AERONAVE_COLS> {
    return (
      (await this.conCombustible())
        ? `${AERONAVE_COLS}, combustible`
        : AERONAVE_COLS
    ) as typeof AERONAVE_COLS;
  }

  /**
   * Prepara `combustible` para un insert/update: `null` = no se manda (la
   * columna es NOT NULL; null en el PATCH = «sin cambio»); en el ALTA sin
   * valor vale el default AVGAS; sin la migración el campo se omite (la BD
   * respondería PGRST204) y queda en el log.
   */
  private async prepararCombustible(
    fila: Record<string, unknown>,
    modo: 'alta' | 'edicion',
  ): Promise<void> {
    const pedido = fila.combustible;
    if (!(await this.conCombustible())) {
      if (pedido != null) {
        this.logger.warn(
          `combustible ${JSON.stringify(pedido)} ignorado: falta la migración 20261005000001 (aeronave.combustible)`,
        );
      }
      delete fila.combustible;
      return;
    }
    if (pedido == null) {
      if (modo === 'alta') fila.combustible = COMBUSTIBLE_DEFAULT;
      else delete fila.combustible;
    }
  }

  async list(filters: ListAeronavesQuery) {
    let query = this.supabase.service
      .from('aeronave')
      .select(await this.aeronaveCols(), { count: 'exact' })
      .order('matricula', { ascending: true })
      .range(filters.offset, filters.offset + filters.limit - 1);

    if (filters.pais_registro)
      query = query.eq('pais_registro', filters.pais_registro);
    if (typeof filters.activa === 'boolean')
      query = query.eq('activa', filters.activa);
    if (filters.q) {
      const term = `%${filters.q}%`;
      query = query.or(`matricula.ilike.${term},modelo.ilike.${term}`);
    }

    const { data, error, count } = await query;
    if (error) throw new Error(`list aeronaves failed: ${error.message}`);

    // Foto principal de cada avión (galería aeronave_imagen): el listado del
    // panel la muestra como avatar de la fila.
    const rows = (data ?? []) as Array<Record<string, unknown>>;
    if (rows.length > 0) {
      const { data: imgs } = await this.supabase.service
        .from('aeronave_imagen')
        .select('aeronave_id, url')
        .in(
          'aeronave_id',
          rows.map((a) => a.id as string),
        )
        .eq('es_principal', true);
      const porAvion = new Map(
        (imgs ?? []).map((i) => [i.aeronave_id as string, i.url as string]),
      );
      for (const a of rows) {
        a.imagen_principal_url = porAvion.get(a.id as string) ?? null;
      }

      // Último tacómetro por avión (el horómetro solo sube: max de todas sus
      // lecturas), en UNA consulta para todo el listado. Regla de asignación
      // por tramo: la escala pertenece al avión de escala.aeronave_id, o al
      // del vuelo cuando no tiene asignación propia.
      //
      // MISMO UNIVERSO QUE `escalasDelAvion`/`currentHobbs` (revisión
      // adversaria 22-sep-2026): tramos CANCELADOS y vuelos CANCELADOS
      // FUERA. El detalle (`metrics.horas_actuales`, `proximo_servicio`) los
      // excluye desde siempre y este listado no, así que un vuelo cancelado
      // con tacos capturados —los hay en prod: el folio 180 conserva 2212.6 /
      // 2213— podía dejar a la lista con un Hobbs MAYOR que el de la ficha, y
      // desde el 22-sep ese número también decide el `servicio` (hito,
      // `faltan_hr`, orden) y el TBO del semáforo (`aptitudBulk`): lista y
      // ficha dirían números distintos del MISMO avión. El `!inner` no es
      // cosmético: sin él PostgREST no filtra la fila padre por
      // `vuelo.estado`.
      const ids = new Set(rows.map((a) => a.id as string));
      // Paginado: sin .range() PostgREST trunca a 1000 filas y el max se
      // calcularía sobre un subconjunto arbitrario, en silencio.
      const tacos = await this.fetchTodas((from, to) =>
        this.supabase.service
          .from('escala')
          .select(
            'aeronave_id, taco_salida, taco_llegada, vuelo:vuelo_id!inner(aeronave_id, estado)',
          )
          .or('taco_salida.not.is.null,taco_llegada.not.is.null')
          .is('cancelada_at', null)
          .neq('vuelo.estado', 'CANCELADO')
          .order('id', { ascending: true })
          .range(from, to),
      );
      const maxTaco = new Map<string, number>();
      for (const e of tacos) {
        const vuelo = e.vuelo as { aeronave_id?: string | null } | null;
        const dueno =
          (e.aeronave_id as string | null) ?? vuelo?.aeronave_id ?? null;
        if (!dueno || !ids.has(dueno)) continue;
        for (const v of [e.taco_salida, e.taco_llegada]) {
          const n = Number(v);
          if (Number.isFinite(n) && n > (maxTaco.get(dueno) ?? -Infinity)) {
            maxTaco.set(dueno, n);
          }
        }
      }
      // Semáforo APTO/NO APTO en lote (petición del cliente: verlo en la
      // lista, no solo en el detalle) + el bloque `servicio` del pizarrón
      // (22-sep-2026), TODO EN LOTE: UNA lectura de etapas y UNA de
      // mantenimientos para la página completa, y el margen del programa
      // automático UNA vez. Nada de `etapasDeServicio(id)` por avión: el
      // listado NUNCA hace por fila lo que la ficha hace por avión.
      const listaIds = [...ids];
      const [aptitud, etapasRows, mantRows, avisoAutomatico] =
        await Promise.all([
          this.aptitudBulk(listaIds, maxTaco),
          // Paginadas: hoy son 22 etapas y 17 órdenes en toda la flota, pero
          // el tope silencioso de 1000 de PostgREST se cruza sin avisar y
          // dejaría aviones sin programa (o sin su último servicio) sin que
          // nadie lo note — misma familia que el anti-cap-1000 del taco.
          this.fetchTodas((from, to) =>
            this.supabase.service
              .from('aeronave_servicio_etapa')
              .select(`${ETAPA_COLS}, aeronave_id`)
              .in('aeronave_id', listaIds)
              .order('id', { ascending: true })
              .range(from, to),
          ),
          this.fetchTodas((from, to) =>
            this.supabase.service
              .from('mantenimiento')
              .select(MANT_SERVICIO_COLS)
              .in('aeronave_id', listaIds)
              .order('id', { ascending: true })
              .range(from, to),
          ),
          this.avisoAutomaticoServicio(),
        ]);
      const etapasPorAvion = agruparPorAeronave(
        etapasRows.map((e) => ({
          aeronave_id: e.aeronave_id as string | null,
          intervalo_hr: Number(e.intervalo_hr),
          nombre: (e.nombre as string | null) ?? null,
          tareas: (e.tareas as string[] | null) ?? [],
        })),
      );
      const mantPorAvion = agruparPorAeronave(
        mantRows as unknown as MantenimientoServicioRow[],
      );
      for (const a of rows) {
        a.ultimo_taco = maxTaco.get(a.id as string) ?? null;
        // ADITIVO (22-sep-2026): las cuatro columnas del pizarrón de la
        // oficina — último servicio, siguiente, restante y tipo. Los números
        // NO se calculan aquí: el hito sale de `proximoServicioDetallado`
        // (la misma fuente que la ficha del avión) y la orden de
        // `ordenAbiertaDelHito`. `null` = el avión no tiene programa.
        a.servicio = armarServicioFila({
          intervalos: a.servicio_intervalos,
          base: a.servicio_horas_base,
          ultimoTaco: maxTaco.get(a.id as string) ?? null,
          etapas: etapasPorAvion.get(a.id as string) ?? [],
          mantenimientos: mantPorAvion.get(a.id as string) ?? [],
          avisoAutomatico,
          proximo: (intervalos, base, horas, etapas, mants) =>
            this.proximoServicioDetallado(
              intervalos,
              base,
              horas,
              etapas,
              mants,
            ),
        });
        const apt = aptitud.get(a.id as string);
        a.apto = apt?.apto ?? true;
        a.no_apto_razones = apt?.razones ?? [];
        // Alta de vuelo sin internet (9-sep-2026, aditivo): la app confirma
        // el squawk ALTA EN CAPTURA con su copia local del catálogo. Mismo
        // criterio que validateAssignTargets (discrepancia severidad ALTA con
        // estado ≠ RESUELTA; mantenimiento EN_TALLER). `en_taller` es
        // INFORMATIVO desde el 11-sep-2026: MARCA ámbar del selector en panel
        // y app — jamás deshabilita ni bloquea el guardado (ver
        // `src/common/aviso-taller.util.ts`).
        a.squawks_alta_abiertos = apt?.squawks_alta ?? 0;
        a.en_taller = apt?.en_taller ?? false;
      }
    }

    return {
      data: rows,
      count: count ?? 0,
      limit: filters.limit,
      offset: filters.offset,
    };
  }

  async findById(id: string) {
    const { data, error } = await this.supabase.service
      .from('aeronave')
      .select(await this.aeronaveCols())
      .eq('id', id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw new NotFoundException(`Aeronave ${id} not found`);
    return data;
  }

  async getSnapshot(id: string) {
    const aeronave = await this.findById(id);
    const [
      motorsRes,
      propellersRes,
      ownersRes,
      reservesRes,
      imagenesRes,
      segurosRes,
      discrepanciasRes,
    ] = await Promise.all([
      this.supabase.service
        .from('motor')
        .select(
          'id, posicion, numero_serie, tipo, fabricante, modelo, horas_totales, turm, tso_base, tbo_horas, tbo_fecha, aeronave_horas_ref, notas, created_at, updated_at, actualizado_por:updated_by(nombre)',
        )
        .eq('aeronave_id', id)
        .order('posicion'),
      this.supabase.service
        .from('helice')
        .select(
          'id, posicion, numero_serie, fabricante, modelo, horas_totales, turm, tso_base, tbo_horas, tbo_fecha, aeronave_horas_ref, notas, created_at, updated_at, actualizado_por:updated_by(nombre)',
        )
        .eq('aeronave_id', id)
        .order('posicion'),
      this.supabase.service
        .from('aeronave_socio')
        .select(
          'id, socio_id, porcentaje, vigente_desde, vigente_hasta, notas, usuario:socio_id(nombre, es_empresa, rol)',
        )
        .eq('aeronave_id', id)
        // Vigencia REAL: sin fecha de fin O con fin en el futuro (día
        // Cancún). Filtrar solo IS NULL escondía socios con vigencia
        // programada a futuro que HOY siguen siendo dueños.
        .or(`vigente_hasta.is.null,vigente_hasta.gte.${this.hoyCancun()}`)
        .order('porcentaje', { ascending: false }),
      this.supabase.service
        .from('reserva_overhaul')
        .select('id, motor_id, monto_por_hora_usd, horas_acumuladas')
        .eq('aeronave_id', id),
      this.supabase.service
        .from('aeronave_imagen')
        .select(IMAGEN_COLS)
        .eq('aeronave_id', id)
        .order('orden', { ascending: true })
        .order('created_at', { ascending: true }),
      this.supabase.service
        .from('aeronave_seguro')
        .select(SEGURO_COLS)
        .eq('aeronave_id', id)
        .order('vigente_hasta', { ascending: false }),
      this.supabase.service
        .from('aeronave_discrepancia')
        .select(DISCREPANCIA_COLS)
        .eq('aeronave_id', id)
        .order('fecha_reporte', { ascending: false }),
    ]);
    if (motorsRes.error) throw new Error(motorsRes.error.message);
    if (propellersRes.error) throw new Error(propellersRes.error.message);
    if (ownersRes.error) throw new Error(ownersRes.error.message);
    if (reservesRes.error) throw new Error(reservesRes.error.message);
    if (imagenesRes.error) throw new Error(imagenesRes.error.message);
    if (segurosRes.error) throw new Error(segurosRes.error.message);
    if (discrepanciasRes.error) throw new Error(discrepanciasRes.error.message);

    // Horas de vida vivas (acumulan con lo volado) + estatus de overhaul (TBO).
    const hobbs = await this.currentHobbs(id);
    const motors = (motorsRes.data ?? []).map((m) => ({
      ...m,
      ...this.componenteEstado(m, hobbs, true),
    }));
    // Las hélices también llevan TURM (taco en su último overhaul) desde
    // ago 2026: mismo cálculo de "desde overhaul" que los motores.
    const propellers = (propellersRes.data ?? []).map((p) => ({
      ...p,
      ...this.componenteEstado(p, hobbs, true),
    }));

    // Reserva de overhaul: horas mostradas = base manual + voladas DERIVADAS.
    const voladas = await this.horasVoladas(id);
    const overhaulReserves = (reservesRes.data ?? []).map((r) => ({
      ...r,
      horas_acumuladas: Number(
        (Number(r.horas_acumuladas ?? 0) + voladas).toFixed(2),
      ),
    }));

    // Semáforo APTO/NO APTO también en el snapshot: /metrics lleva gate de
    // roles financieros (ADMIN/ANALISTA/SOCIO) y el COORDINADOR — que asigna
    // vuelos y captura squawks — se quedaba sin ver el NO APTO en el detalle.
    const aptitud = (await this.aptitudBulk([id], new Map([[id, hobbs]]))).get(
      id,
    );

    // RESERVA CON VIGENCIA (10-nov-2026, API 0.0.135, invariante 130;
    // ADITIVO): las tarifas con su «a partir de» para la ficha. Best-effort:
    // un fallo de esta lectura no tumba la ficha (`disponible:false`).
    const reservaVigencias = await this.vigenciasReservaDeFicha(id);

    return {
      ...aeronave,
      airworthiness: aptitud ?? { apto: true, razones: [] },
      motors,
      propellers,
      owners: ownersRes.data ?? [],
      overhaul_reserves: overhaulReserves,
      reserva_overhaul_vigencias: reservaVigencias,
      imagenes: imagenesRes.data ?? [],
      seguros: segurosRes.data ?? [],
      discrepancias: discrepanciasRes.data ?? [],
    };
  }

  /**
   * Tramos (escalas) que pertenecen a ESTE avión, con la regla de la
   * asignación por tramo: el tramo es del avión si `escala.aeronave_id` es el
   * avión, o si la escala no tiene avión propio y el vuelo (espejo) sí lo es.
   * Filtrar solo por `vuelo.aeronave_id` atribuía las horas/hobbs de un tramo
   * volado en OTRO avión (redondos con ida/regreso en aviones distintos).
   * Siempre excluye vuelos CANCELADOS. `select` permite pedir más columnas
   * (debe incluir el embed `vuelo:vuelo_id!inner(aeronave_id, estado)` para
   * que los filtros del join apliquen).
   */
  /**
   * Bitácoras de vuelo imprimibles del avión (réplica de la plantilla del
   * equipo): UNA fila por VUELO con fecha, tacómetro inicial, horas voladas,
   * tacómetro final y la ruta en minúsculas ("cun-pps-cun"); una PÁGINA por
   * libro (planeador, motor, hélice), todas con las mismas filas y distinto
   * tiempo acumulado — los tiempos de planeador, motor y hélice difieren
   * porque cada uno tiene su propia base (ficha del avión / del componente).
   * Se imprime, se recorta y se pega en cada bitácora física. Sin rango =
   * todo el histórico. La derivación de tiempos vive en bitacora-tiras.util.
   */
  async bitacoraTacoPdf(
    id: string,
    desdePedido?: string,
    hasta?: string,
    opts: {
      tiras?: readonly string[];
      /** DEPRECADO: solo cuenta sin `tiras` (ver resolverTirasSolicitadas). */
      formato?: 'PLANEADOR' | 'MOTOR_HELICE';
      heliceBase?: number;
    } = {},
  ): Promise<{ buffer: Buffer; matricula: string; desde: string | null }> {
    const aeronave = await this.findById(id);
    // SIN INICIO OFICIAL (excepción de la invariante 86, 3-nov-2026,
    // 0.0.117): la bitácora es el libro físico de mantenimiento y lleva TODOS
    // los vuelos (la oficina pidió imprimir desde agosto). El rango es el
    // pedido tal cual (`desde` vacío ⇒ todo el histórico). Los tiempos no
    // dependen del rango: el acumulado de cada renglón sale de la BASE de la
    // ficha (avión/componente) + el tacómetro (`bitacora-tiras.util`); la
    // hélice sin ficha usa `helice_base` = el tiempo que la oficina teclea
    // para el PRIMER renglón impreso. El nombre del archivo lleva este
    // `desde` (devuelto aquí).
    const desde = desdePedido ?? null;
    // Escalas + fichas de motores/hélices (horas ancladas a un tacómetro): de
    // ahí salen los tiempos de cada libro. Solo las columnas de la bitácora.
    const [rows, motoresRes, helicesRes] = await Promise.all([
      this.escalasDelAvion(
        id,
        'orden, origen_iata, destino_iata, es_sobrevuelo, taco_salida, taco_llegada, vuelo:vuelo_id!inner(id, fecha_vuelo, estado, aeronave_id)',
      ),
      this.supabase.service
        .from('motor')
        .select('posicion, numero_serie, horas_totales, aeronave_horas_ref')
        .eq('aeronave_id', id),
      this.supabase.service
        .from('helice')
        .select('posicion, numero_serie, horas_totales, aeronave_horas_ref')
        .eq('aeronave_id', id),
    ]);
    // Nunca degradar a "sin ficha" en silencio: cambiaría los tiempos impresos.
    if (motoresRes.error) throw new Error(motoresRes.error.message);
    if (helicesRes.error) throw new Error(helicesRes.error.message);

    const unwrapOne = <T>(v: T | T[] | null | undefined): T | null =>
      Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
    // Corte del rango en hora Cancún (regla transversal de periodos).
    const desdeTs = desde
      ? new Date(`${desde}T00:00:00-05:00`).getTime()
      : null;
    const hastaTs = hasta
      ? new Date(`${hasta}T23:59:59-05:00`).getTime()
      : null;

    interface LegBitacora {
      orden: number;
      origen: string;
      destino: string;
      sobrevuelo: boolean;
      salida: number | null;
      llegada: number | null;
    }
    const porVuelo = new Map<string, { fecha: string; legs: LegBitacora[] }>();
    for (const r of rows) {
      const vuelo = unwrapOne(
        r.vuelo as { id?: string; fecha_vuelo?: string | null } | null,
      );
      const fecha = vuelo?.fecha_vuelo ?? null;
      if (!vuelo?.id || !fecha) continue; // sin fecha no hay renglón de bitácora
      const ts = new Date(fecha).getTime();
      if (desdeTs !== null && ts < desdeTs) continue;
      if (hastaTs !== null && ts > hastaTs) continue;
      const g =
        porVuelo.get(vuelo.id) ??
        porVuelo.set(vuelo.id, { fecha, legs: [] }).get(vuelo.id)!;
      g.legs.push({
        orden: Number(r.orden) || 0,
        origen: typeof r.origen_iata === 'string' ? r.origen_iata : '',
        destino: typeof r.destino_iata === 'string' ? r.destino_iata : '',
        sobrevuelo: r.es_sobrevuelo === true,
        salida: r.taco_salida == null ? null : Number(r.taco_salida),
        llegada: r.taco_llegada == null ? null : Number(r.taco_llegada),
      });
    }

    const filas: FilaBaseBitacora[] = [];
    for (const { fecha, legs } of porVuelo.values()) {
      legs.sort((a, b) => a.orden - b.orden);
      // Tacómetro inicial = salida del primer tramo con lectura; final =
      // llegada del último. Un vuelo aún sin llegadas no genera renglón
      // (igual que a mano: la fila se escribe con el vuelo cerrado).
      const inicial = legs.find((l) => l.salida != null)?.salida ?? null;
      const final =
        [...legs].reverse().find((l) => l.llegada != null)?.llegada ?? null;
      if (inicial == null || final == null) continue;
      const horas = legs.reduce(
        (sum, l) =>
          l.salida != null && l.llegada != null && l.llegada > l.salida
            ? sum + (l.llegada - l.salida)
            : sum,
        0,
      );
      // Cadena de la ruta: origen del primer tramo + destino de cada tramo;
      // un sobrevuelo (origen = destino) intercala "sobrevuelo" como en la
      // plantilla manual; un salto de base (reposicionado fuera del vuelo)
      // agrega el nuevo origen para no mentir la continuidad.
      const tokens: string[] = [];
      for (const l of legs) {
        if (tokens.length === 0 || tokens[tokens.length - 1] !== l.origen) {
          tokens.push(l.origen);
        }
        if (l.sobrevuelo) tokens.push('sobrevuelo');
        tokens.push(l.destino);
      }
      filas.push({
        fecha,
        taco_inicial: Number(inicial.toFixed(1)),
        horas: Number(horas.toFixed(1)),
        taco_final: Number(final.toFixed(1)),
        ruta: tokens.join('-').toLowerCase(),
      });
    }
    // Cronológico como el libro físico; empates del día por tacómetro.
    filas.sort(
      (a, b) =>
        new Date(a.fecha).getTime() - new Date(b.fecha).getTime() ||
        a.taco_inicial - b.taco_inicial,
    );

    // Una tira por libro pedido (default: planeador, motor y hélice), todas
    // con las MISMAS filas; el tiempo de cada componente se deriva del
    // tacómetro con su base (ficha del avión / motor / hélice) o, para la
    // hélice sin ficha, con el valor del primer renglón tecleado por oficina.
    const tiras = construirTiras({
      tiras: resolverTirasSolicitadas({
        tiras: opts.tiras,
        formato: opts.formato,
      }),
      filasBase: filas,
      aeronave,
      motores: motoresRes.data ?? [],
      helices: helicesRes.data ?? [],
      heliceBase: opts.heliceBase ?? null,
    });

    const buffer = await this.pyservices.generateBitacoraTacoPdf({
      matricula: (aeronave.matricula as string) ?? '',
      modelo: (aeronave.modelo as string) ?? null,
      desde: desde ?? null,
      hasta: hasta ?? null,
      generado: new Date().toISOString(),
      tiras,
    });
    return {
      buffer,
      matricula: (aeronave.matricula as string) ?? 'avion',
      desde: desde ?? null,
    };
  }

  /**
   * Trae TODAS las filas de una consulta paginando en bloques de 1000:
   * PostgREST trunca a 1000 por default y el excedente se perdía EN SILENCIO
   * (último taco / horas calculados sobre un subconjunto arbitrario — hoy
   * van ~230 escalas, pero al ritmo actual el tope llegaba en meses).
   */
  private async fetchTodas(
    builder: (
      from: number,
      to: number,
    ) => PromiseLike<{
      data: unknown[] | null;
      error: { message: string } | null;
    }>,
  ): Promise<Array<Record<string, unknown>>> {
    const PAGE = 1000;
    const out: Array<Record<string, unknown>> = [];
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await builder(from, from + PAGE - 1);
      // Nunca degradar a [] en silencio: estas filas alimentan horas/hobbs.
      if (error) throw new Error(error.message);
      const chunk = (data ?? []) as Array<Record<string, unknown>>;
      out.push(...chunk);
      if (chunk.length < PAGE) break;
    }
    return out;
  }

  private async escalasDelAvion(
    aeronaveId: string,
    select = 'taco_salida, taco_llegada, vuelo:vuelo_id!inner(aeronave_id, estado)',
  ): Promise<Array<Record<string, unknown>>> {
    const [propias, heredadas] = await Promise.all([
      // Tramos asignados explícitamente a este avión (escala.aeronave_id).
      // Tramos CANCELADOS fuera: no volaron (sus tacos ya vienen en null,
      // pero así tampoco aparecen en histórico/bitácora).
      this.fetchTodas((from, to) =>
        this.supabase.service
          .from('escala')
          .select(select)
          .eq('aeronave_id', aeronaveId)
          .is('cancelada_at', null)
          .neq('vuelo.estado', 'CANCELADO')
          .order('id', { ascending: true })
          .range(from, to),
      ),
      // Tramos sin avión propio: heredan el del vuelo.
      this.fetchTodas((from, to) =>
        this.supabase.service
          .from('escala')
          .select(select)
          .is('aeronave_id', null)
          .eq('vuelo.aeronave_id', aeronaveId)
          .is('cancelada_at', null)
          .neq('vuelo.estado', 'CANCELADO')
          .order('id', { ascending: true })
          .range(from, to),
      ),
    ]);
    // El select dinámico deja al cliente sin tipo inferido: normalizamos a
    // Record<string, unknown> (los consumidores castean sus columnas).
    return [...propias, ...heredadas];
  }

  /**
   * Horas voladas reales del avión, DERIVADAS de las escalas (suma de
   * taco_llegada − taco_salida en vuelos no cancelados). Fuente única para la
   * reserva de overhaul mostrada: nunca se incrementa un contador aparte, así
   * un ajuste de tacómetro posterior se refleja solo y no hay doble conteo.
   */
  private async horasVoladas(aeronaveId: string): Promise<number> {
    const escalas = await this.escalasDelAvion(aeronaveId);
    let horas = 0;
    for (const e of escalas) {
      if (e.taco_salida == null || e.taco_llegada == null) continue;
      const h = Number(e.taco_llegada) - Number(e.taco_salida);
      if (Number.isFinite(h) && h > 0) horas += h;
    }
    return Number(horas.toFixed(2));
  }

  /** Día actual (yyyy-mm-dd) en hora Cancún — regla del repo para cortes. */
  /**
   * Detalle del GASTO DE COMBUSTIBLE del avión por mes (regla 26-ago-2026:
   * el gas se controla POR AVIÓN, ya no por vuelo). MISMO filtro que la hoja
   * "combustible" del balance y que el reparto a socios: aeronave_id CRUDO +
   * categoría GAS + eje fecha_gasto — así los totales de la card cuadran
   * EXACTO con el Excel del mes. Solo agrega por moneda NATIVA (MXN/USD):
   * la conversión formal a una moneda vive en el balance (tc_gasto ?? tc del
   * vuelo ?? tc promedio) y no se duplica aquí (fuente única de cálculo).
   */
  async combustibleMensual(id: string, meses = 12) {
    await this.findById(id); // 404 limpio si el avión no existe

    // Ventana móvil: primer día del mes (meses−1) atrás … fin del mes
    // corriente, en día Cancún (fecha_gasto es DATE capturada en ese eje).
    const hoy = this.hoyCancun();
    const [y, m] = hoy.split('-').map(Number);
    const idx = y * 12 + (m - 1) - (meses - 1);
    const desdeVentana = `${String(Math.floor(idx / 12)).padStart(4, '0')}-${String(
      (idx % 12) + 1,
    ).padStart(2, '0')}-01`;
    // INICIO OFICIAL (invariante 86): sin meses anteriores al inicio.
    const desde =
      pisoDia(desdeVentana, await inicioOficialDe(this.configuracion)) ??
      desdeVentana;
    // Cota superior EXCLUSIVA = 1º del mes siguiente: cubre cargas del mes
    // corriente con fecha posterior a hoy sin fabricar "31 de septiembre".
    const sig = y * 12 + m; // índice del mes siguiente
    const limSup = `${String(Math.floor(sig / 12)).padStart(4, '0')}-${String(
      (sig % 12) + 1,
    ).padStart(2, '0')}-01`;

    // Sin cap de PostgREST (default 1000): paginar hasta cubrir todo el
    // rango (patrón anti-cap del repo — un mes incompleto es una mentira).
    interface Row {
      fecha_gasto: string;
      monto: number | string;
      moneda: string;
      litros: number | string | null;
    }
    const rows: Row[] = [];
    const PAGE = 1000;
    for (;;) {
      const { data, error } = await this.supabase.service
        .from('gasto')
        .select('fecha_gasto, monto, moneda, litros')
        .eq('aeronave_id', id)
        .eq('categoria', 'GAS')
        .gte('fecha_gasto', desde)
        .lt('fecha_gasto', limSup)
        .order('fecha_gasto', { ascending: true })
        .order('id', { ascending: true })
        .range(rows.length, rows.length + PAGE - 1);
      if (error) {
        throw new Error(`Combustible mensual: ${error.message}`);
      }
      rows.push(...((data ?? []) as unknown as Row[]));
      if (!data || data.length < PAGE) break;
    }

    // Agregado por mes en moneda NATIVA. Solo meses con cargas.
    const porMes = new Map<
      string,
      {
        mes: string;
        cargas: number;
        litros: number;
        sin_litros: number;
        mxn: number;
        usd: number;
      }
    >();
    for (const r of rows) {
      const mes = r.fecha_gasto.slice(0, 7);
      let acc = porMes.get(mes);
      if (!acc) {
        acc = { mes, cargas: 0, litros: 0, sin_litros: 0, mxn: 0, usd: 0 };
        porMes.set(mes, acc);
      }
      acc.cargas += 1;
      const litros = r.litros == null ? null : Number(r.litros);
      if (litros != null && litros > 0) acc.litros += litros;
      else acc.sin_litros += 1;
      const monto = Number(r.monto) || 0;
      if (r.moneda === 'USD') acc.usd += monto;
      else acc.mxn += monto;
    }
    const round2 = (n: number) => Math.round(n * 100) / 100;
    const meses_ = [...porMes.values()]
      .sort((a, b) => (a.mes < b.mes ? 1 : -1))
      .map((x) => ({
        ...x,
        litros: round2(x.litros),
        mxn: round2(x.mxn),
        usd: round2(x.usd),
      }));
    return { desde, hasta: hoy.slice(0, 7), meses: meses_ };
  }

  private hoyCancun(): string {
    return new Date().toLocaleDateString('en-CA', {
      timeZone: 'America/Cancun',
    });
  }

  /**
   * Vigencia del documento «Seguro» de «Permisos y licencias» por avión, solo
   * para REDACTAR la razón de la póliza vencida. Nunca lanza: sin el dato la
   * razón sale sin citar el documento y el semáforo decide igual.
   */
  private async documentoSeguroDe(ids: string[]): Promise<Map<string, string>> {
    try {
      return await this.expirations.vigenciaDocumentoSeguro(ids);
    } catch {
      return new Map();
    }
  }

  /** Horas actuales (último Hobbs) de un avión = máximo tacómetro registrado. */
  // Público a propósito: engines/propellers usan ESTE eje de horas (no
  // duplicar la regla de asignación por tramo).
  async currentHobbs(aeronaveId: string): Promise<number> {
    const escalas = await this.escalasDelAvion(aeronaveId);
    let max = 0;
    for (const e of escalas) {
      for (const v of [e.taco_salida, e.taco_llegada]) {
        if (v != null) max = Math.max(max, Number(v));
      }
    }
    return Number(max.toFixed(1));
  }

  /**
   * Horas de vida vivas de un componente (motor/hélice) y horas restantes a su
   * overhaul (TBO). Si no hay referencia/TBO, devuelve los valores que se puedan.
   *
   * TURM (columna LEGADA `turm`) = lectura del TACÓMETRO DEL AVIÓN en la
   * última reparación mayor (así lo captura el mecánico: N990GG turm=4290.5
   * con taco 5543.9 → 1253.4 hrs desde overhaul). Restarlo de las horas de
   * vida del motor —otra escala— daba 0 o negativos en toda la flota. Sin
   * TURM capturado, el respaldo son las horas de vida (hélices, o motor
   * recién anclado).
   *
   * `turm_componente` de la RESPUESTA = **T.U.R.M. de la bitácora física =
   * Tiempo desde la Última Reparación Mayor = TSO vivo** (22-sep-2026).
   * Antes devolvía «las horas de vida que tenía el componente EN su
   * overhaul» (horas_actuales − TSO), que es el número contrario al que
   * pinta la bitácora y al que teclea la oficina en el panel. Se conserva el
   * campo (forma de la respuesta sin cambios) y es idéntico a
   * `horas_desde_overhaul` cuando hubo overhaul; `null` = sin overhaul.
   *
   * Público a propósito: la alerta de TBO (alerts.service) usa ESTE cálculo —
   * no duplicar la aritmética.
   */
  componenteEstado(
    c: Record<string, unknown>,
    hobbs: number,
    conTurm: boolean,
  ): {
    horas_actuales: number;
    tbo_restante: number | null;
    horas_desde_overhaul: number;
    turm_componente: number | null;
    vida_usada_pct: number | null;
    hobbs_avion: number;
  } {
    // Aritmética única (horas-componente.util), compartida con la bitácora
    // impresa; aquí SIEMPRE recortada a 0: el "hoy" nunca resta vida.
    const { delta, horas: horasActuales } = horasVivasComponente(c, hobbs, {
      recortar: true,
    });
    const tbo = Number(c.tbo_horas ?? 0);
    // TSO canónico: tso_base viaja CON el componente (marco del componente,
    // anclado en aeronave_horas_ref) y sobrevive traslados entre aviones.
    // Respaldo legado: turm en escala del taco del avión (TSO = hobbs − turm),
    // solo válido mientras el componente no se haya movido de avión.
    // Sin overhaul registrado: TSO = TSN (horas de vida).
    const tsoBase = c.tso_base != null ? Number(c.tso_base) : null;
    const turm = conTurm ? Number(c.turm ?? 0) : 0;
    const desdeOverhaul =
      tsoBase != null
        ? Math.max(0, tsoBase + delta)
        : turm > 0
          ? Math.max(0, hobbs - turm)
          : horasActuales;
    // T.U.R.M. como lo imprime la bitácora física (y como lo captura la
    // oficina): TIEMPO desde la última reparación mayor = TSO vivo.
    // Null = sin overhaul registrado.
    const tuvoOverhaul = tsoBase != null || turm > 0;
    const turmComponente = tuvoOverhaul
      ? Number(desdeOverhaul.toFixed(1))
      : null;
    const tboRestante =
      tbo > 0 ? Number((tbo - desdeOverhaul).toFixed(1)) : null;
    // Porcentaje de vida consumida del ciclo TBO (para la barra del panel);
    // se calcula aquí para que el panel no invente su propia aritmética.
    const vidaUsadaPct =
      tbo > 0
        ? Number(
            (
              Math.min(100, Math.max(0, (desdeOverhaul / tbo) * 100)) || 0
            ).toFixed(1),
          )
        : null;
    return {
      horas_actuales: horasActuales,
      tbo_restante: tboRestante,
      horas_desde_overhaul: Number(desdeOverhaul.toFixed(1)),
      turm_componente: turmComponente,
      vida_usada_pct: vidaUsadaPct,
      hobbs_avion: hobbs,
    };
  }

  async create(dto: CreateAeronaveDto, createdBy: string) {
    // `reserva_overhaul_desde` no es columna de `aeronave` (invariante 130).
    const { servicio_etapas, reserva_overhaul_desde, ...rest } = dto;
    await this.assertReservaDesdeGuardable(
      reserva_overhaul_desde,
      rest.reserva_overhaul_hr_usd,
    );
    const fila: Record<string, unknown> = { ...rest };
    await this.prepararCombustible(fila, 'alta');
    const { data, error } = await this.supabase.service
      .from('aeronave')
      .insert({ ...fila, created_by: createdBy, updated_by: createdBy })
      .select(await this.aeronaveCols())
      .maybeSingle();
    if (error) {
      if (error.code === '23505')
        throw new BadRequestException('matricula already exists');
      throw new Error(error.message);
    }
    // LA FICHA MANDA (9-nov-2026, API 0.0.131, invariante 126): la tarifa de
    // reserva de overhaul de la ficha baja a las tablas que leen el balance
    // y el reparto (con vigencia desde el 10-nov-2026, invariante 130).
    await this.aplicarReservaDeFicha(
      (data as { id: string }).id,
      rest.reserva_overhaul_hr_usd,
      reserva_overhaul_desde,
      createdBy,
    );
    if (servicio_etapas !== undefined) {
      return this.update(
        (data as { id: string }).id,
        { servicio_etapas },
        createdBy,
      );
    }
    return data!;
  }

  async update(id: string, dto: UpdateAeronaveDto, updatedBy: string) {
    if (Object.keys(dto).length === 0) return this.findById(id);
    // `reserva_overhaul_desde` no es columna de `aeronave` (invariante 130).
    const { servicio_etapas, reserva_overhaul_desde, ...rest } = dto;
    await this.assertReservaDesdeGuardable(
      reserva_overhaul_desde,
      rest.reserva_overhaul_hr_usd,
    );
    if (
      reserva_overhaul_desde !== undefined &&
      Object.keys(rest).length === 0 &&
      servicio_etapas === undefined
    ) {
      // Solo llegó la fecha, sin tarifa: no hay nada que guardar.
      return this.findById(id);
    }
    const patch: Record<string, unknown> = { ...rest, updated_by: updatedBy };
    await this.prepararCombustible(patch, 'edicion');
    // Programa de servicio: las etapas (con tareas) son la fuente de verdad y
    // servicio_intervalos se deriva de ellas — un solo camino de escritura.
    if (servicio_etapas !== undefined) {
      patch.servicio_intervalos = await this.syncServicioEtapas(
        id,
        servicio_etapas,
        updatedBy,
      );
    } else if (rest.servicio_intervalos !== undefined) {
      // Camino legado (solo números): sincroniza etapas CONSERVANDO nombre y
      // tareas de los intervalos que se quedan.
      const actuales = await this.etapasDeServicio(id);
      const etapas = [
        ...new Set(
          (rest.servicio_intervalos ?? [])
            .map(Number)
            .filter((n) => Number.isFinite(n) && n > 0),
        ),
      ].map((int) => {
        const previa = actuales.find(
          (e) => Math.abs(e.intervalo_hr - int) <= 0.05,
        );
        return {
          intervalo_hr: int,
          nombre: previa?.nombre ?? undefined,
          tareas: previa?.tareas ?? [],
        };
      });
      patch.servicio_intervalos = await this.syncServicioEtapas(
        id,
        etapas,
        updatedBy,
      );
    }
    const { data, error } = await this.supabase.service
      .from('aeronave')
      .update(patch)
      .eq('id', id)
      .select(await this.aeronaveCols())
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw new NotFoundException(`Aeronave ${id} not found`);
    // LA FICHA MANDA (9-nov-2026, API 0.0.131, invariante 126), con vigencia
    // desde el 10-nov-2026 (invariante 130).
    if (rest.reserva_overhaul_hr_usd !== undefined) {
      await this.aplicarReservaDeFicha(
        id,
        rest.reserva_overhaul_hr_usd,
        reserva_overhaul_desde,
        updatedBy,
      );
    }
    return data;
  }

  // ============ RESERVA DE OVERHAUL CON VIGENCIA (invariante 130) ============

  /**
   * RESERVA DE OVERHAUL CON VIGENCIA — «a partir de» (10-nov-2026, API
   * 0.0.135, invariante 130). Pedido del cliente: «que pudiéramos ponerle
   * desde cuándo entra en vigor esa reserva de overhaul… que dijera ahí "a
   * partir de" y la fecha a partir de cuándo quiere que afecte». La tarifa
   * de la ficha se aplicaba EN VIVO a todo mes sin cierre formal: capturarla
   * movía septiembre y octubre, ya entregados a los socios sin reserva.
   *
   * Cada tarifa vive en `reserva_overhaul_vigencia` con su `vigente_desde`;
   * el balance y el reparto multiplican las horas de cada vuelo por la
   * tarifa vigente el día del vuelo (`common/reserva-overhaul.util`). Una
   * tarifa que se corrige guarda la anterior en `historial` y una que se
   * elimina queda con `deleted_at` (nada se borra: se sabe quién y cuándo).
   */
  private async assertReservaDesdeGuardable(
    desde: string | undefined,
    usdHr?: number | null,
  ): Promise<void> {
    // TODO lo que puede rechazar va ANTES de escribir la ficha: un 400/503
    // después del UPDATE dejaría la ficha guardada y la tarifa no.
    const conVigencias = await reservaVigenciaDisponible(this.supabase.service);
    if (desde !== undefined) {
      if (!conVigencias) throw this.reservaVigenciaNoDisponible();
      if (!esDiaReal(desde)) {
        throw new BadRequestException({
          message: MENSAJE_RESERVA_FECHA_INVALIDA,
          error: 'RESERVA_FECHA_INVALIDA',
        });
      }
    }
    if (
      conVigencias &&
      typeof usdHr === 'number' &&
      usdHr > RESERVA_TARIFA_MAX_USD_HR
    ) {
      throw new BadRequestException({
        message: MENSAJE_RESERVA_TARIFA_INVALIDA,
        error: 'RESERVA_TARIFA_INVALIDA',
      });
    }
  }

  private reservaVigenciaNoDisponible(): ServiceUnavailableException {
    return new ServiceUnavailableException({
      message: MENSAJE_RESERVA_VIGENCIA_NO_DISPONIBLE,
      error: 'MIGRACION_PENDIENTE',
      details: { migracion: MIGRACION_RESERVA_VIGENCIA },
    });
  }

  /** Tarifas VIVAS de un avión (la más reciente primero). */
  private async filasVigenciaReserva(
    aeronaveId: string,
  ): Promise<ReservaVigenciaFila[]> {
    const { data, error } = await this.supabase.service
      .from(TABLA_RESERVA_VIGENCIA)
      .select(COLS_RESERVA_VIGENCIA)
      .eq('aeronave_id', aeronaveId)
      .is('deleted_at', null)
      .order('vigente_desde', { ascending: false });
    if (error) throw new Error(error.message);
    return data ?? [];
  }

  /** Lo que la ficha pinta (nunca lanza: `disponible:false` si no se pudo). */
  private async vigenciasReservaDeFicha(
    aeronaveId: string,
  ): Promise<{ disponible: boolean; vigencias: VigenciaReserva[] }> {
    try {
      if (!(await reservaVigenciaDisponible(this.supabase.service))) {
        return { disponible: false, vigencias: [] };
      }
      return {
        disponible: true,
        vigencias: vigenciasParaFicha(
          await this.filasVigenciaReserva(aeronaveId),
          this.hoyCancun(),
        ),
      };
    } catch (e) {
      this.logger.warn(
        `Tarifas de la reserva de overhaul de ${aeronaveId}: no se pudieron leer (${e instanceof Error ? e.message : String(e)})`,
      );
      return { disponible: false, vigencias: [] };
    }
  }

  /** `GET /v1/aircraft/:id/reserva-overhaul/vigencias`. */
  async listarVigenciasReserva(
    aeronaveId: string,
  ): Promise<{ disponible: boolean; vigencias: VigenciaReserva[] }> {
    await this.findById(aeronaveId);
    if (!(await reservaVigenciaDisponible(this.supabase.service))) {
      return { disponible: false, vigencias: [] };
    }
    return {
      disponible: true,
      vigencias: vigenciasParaFicha(
        await this.filasVigenciaReserva(aeronaveId),
        this.hoyCancun(),
      ),
    };
  }

  /** Motores que aportan a la reserva: los dados de alta; si no, la ficha. */
  private async motoresParaReserva(aeronaveId: string): Promise<number> {
    const [motores, avion] = await Promise.all([
      this.supabase.service
        .from('motor')
        .select('id')
        .eq('aeronave_id', aeronaveId),
      this.supabase.service
        .from('aeronave')
        .select('num_motores')
        .eq('id', aeronaveId)
        .maybeSingle(),
    ]);
    if (motores.error) throw new Error(motores.error.message);
    const dados = Array.isArray(motores.data) ? motores.data.length : 0;
    if (dados > 0) return dados;
    const ficha = Number(
      (avion.data as { num_motores?: unknown } | null)?.num_motores,
    );
    return Number.isInteger(ficha) && ficha >= 1 ? ficha : 1;
  }

  /**
   * Crea la tarifa de ese día o CORRIGE la que ya existe (misma fecha): la
   * tarifa anterior queda en `historial` con quién y cuándo la cambió.
   * Devuelve si escribió algo (misma tarifa ⇒ nada).
   */
  private async escribirVigenciaReserva(
    aeronaveId: string,
    v: {
      vigente_desde: string;
      usd_hr_por_motor: number;
      motores: number | null;
      /** undefined = no tocar las notas de una tarifa que ya existe. */
      notas?: string | null;
    },
    actorId: string,
  ): Promise<boolean> {
    const sb = this.supabase.service;
    const ahora = new Date().toISOString();
    const vivas = await this.filasVigenciaReserva(aeronaveId);
    const actual = vivas.find(
      (f) => String(f.vigente_desde).slice(0, 10) === v.vigente_desde,
    );
    if (actual) {
      const tarifaAntes = Number(actual.usd_hr_por_motor);
      const motoresAntes = Number(actual.motores);
      const motores = v.motores ?? motoresAntes;
      const cambiaNotas =
        v.notas !== undefined && (v.notas ?? null) !== (actual.notas ?? null);
      if (
        tarifaAntes === v.usd_hr_por_motor &&
        motoresAntes === motores &&
        !cambiaNotas
      ) {
        return false;
      }
      const previo: unknown[] = Array.isArray(actual.historial)
        ? (actual.historial as unknown[])
        : [];
      const historial = [
        ...previo,
        {
          usd_hr_por_motor: tarifaAntes,
          motores: motoresAntes,
          notas: actual.notas ?? null,
          hasta: ahora,
          cambio_por: actorId,
        },
      ];
      const { error } = await sb
        .from(TABLA_RESERVA_VIGENCIA)
        .update({
          usd_hr_por_motor: v.usd_hr_por_motor,
          motores,
          ...(v.notas !== undefined ? { notas: v.notas } : {}),
          historial,
          updated_by: actorId,
          updated_at: ahora,
        })
        .eq('id', actual.id)
        .is('deleted_at', null);
      if (error) throw new Error(error.message);
      this.logger.log(
        `Reserva de overhaul de ${aeronaveId}: tarifa desde ${v.vigente_desde} corregida ${tarifaAntes} × ${motoresAntes} ⇒ ${v.usd_hr_por_motor} × ${motores} USD/hr por ${actorId}`,
      );
      return true;
    }
    const motores = v.motores ?? (await this.motoresParaReserva(aeronaveId));
    const { error } = await sb.from(TABLA_RESERVA_VIGENCIA).insert({
      aeronave_id: aeronaveId,
      vigente_desde: v.vigente_desde,
      usd_hr_por_motor: v.usd_hr_por_motor,
      motores,
      notas: v.notas ?? null,
      created_by: actorId,
      updated_by: actorId,
    });
    if (error) {
      // Carrera: otra persona creó la tarifa de ese día entre la lectura y
      // el alta ⇒ se corrige esa.
      if (error.code === '23505') {
        return this.escribirVigenciaReserva(aeronaveId, v, actorId);
      }
      throw new Error(error.message);
    }
    this.logger.log(
      `Reserva de overhaul de ${aeronaveId}: tarifa nueva ${v.usd_hr_por_motor} × ${motores} USD/hr a partir del ${v.vigente_desde} por ${actorId}`,
    );
    return true;
  }

  /**
   * Tras cualquier cambio de tarifas: la ficha (`reserva_overhaul_hr_usd`)
   * queda con la tarifa por motor que vale HOY (null si todavía no empieza
   * ninguna) y la tabla legada por motor con esa misma tarifa — así un API
   * anterior (o la tabla nueva vacía) sigue viendo la tarifa vigente.
   */
  private async alinearReservaVigente(
    aeronaveId: string,
    actorId: string,
  ): Promise<void> {
    const vigencias = vigenciasParaFicha(
      await this.filasVigenciaReserva(aeronaveId),
      this.hoyCancun(),
    );
    const hoy = vigencias.find((v) => v.vigente_hoy) ?? null;
    const tarifa = hoy ? hoy.usd_hr_por_motor : null;
    const { error } = await this.supabase.service
      .from('aeronave')
      .update({ reserva_overhaul_hr_usd: tarifa, updated_by: actorId })
      .eq('id', aeronaveId);
    if (error) throw new Error(error.message);
    await this.sincronizarReservaOverhaul(aeronaveId, tarifa);
  }

  /**
   * La tarifa que llega con la FICHA (`reserva_overhaul_hr_usd` +
   * `reserva_overhaul_desde`). Sin la migración: solo la tabla por motor,
   * como siempre. Con ella: la tarifa de ese día; sin «a partir de» corrige
   * la que vale HOY (la que la ficha enseña) o, si el avión no tiene
   * ninguna vigente, la crea «desde siempre» (lo que hacía la ficha de
   * antes). Vacía = no se toca; 0 solo con fecha (= sin reserva desde ahí).
   */
  private async aplicarReservaDeFicha(
    aeronaveId: string,
    usdHr: number | null | undefined,
    desde: string | undefined,
    actorId: string,
  ): Promise<void> {
    if (!(await reservaVigenciaDisponible(this.supabase.service))) {
      await this.sincronizarReservaOverhaul(aeronaveId, usdHr);
      return;
    }
    const tarifa = Number(usdHr);
    const conTarifa =
      usdHr != null &&
      Number.isFinite(tarifa) &&
      tarifa >= 0 &&
      !(tarifa === 0 && desde === undefined);
    let cambio = false;
    if (conTarifa) {
      let fecha = desde;
      if (fecha === undefined) {
        const hoy = this.hoyCancun();
        const vigente = (await this.filasVigenciaReserva(aeronaveId)).find(
          (f) => String(f.vigente_desde).slice(0, 10) <= hoy,
        );
        fecha = vigente
          ? String(vigente.vigente_desde).slice(0, 10)
          : RESERVA_DESDE_SIEMPRE;
      }
      // La ficha admite más decimales (su columna redondea a centavos): la
      // tarifa de la vigencia va a centavos, igual.
      const v = validarVigenciaReserva({
        vigente_desde: fecha,
        usd_hr_por_motor: Math.round(tarifa * 100) / 100,
      });
      if (!v.ok) {
        throw new BadRequestException({ message: v.mensaje, error: v.codigo });
      }
      cambio = await this.escribirVigenciaReserva(
        aeronaveId,
        {
          vigente_desde: v.vigente_desde,
          usd_hr_por_motor: v.usd_hr_por_motor,
          motores: null,
        },
        actorId,
      );
    }
    // La ficha queda SIEMPRE con la tarifa que vale hoy (aunque el formulario
    // la haya vaciado o mandado 0 sin fecha: eso no quita ninguna tarifa).
    await this.alinearReservaVigente(aeronaveId, actorId);
    if (cambio) avisarCambioUtilidadesSocios();
  }

  /**
   * `PUT /v1/aircraft/:id/reserva-overhaul/vigencias`: la tarifa «a partir
   * de» un día (misma fecha = corregirla). Responde las tarifas del avión.
   */
  async guardarVigenciaReserva(
    aeronaveId: string,
    dto: {
      vigente_desde: string;
      usd_hr_por_motor: number;
      motores?: number;
      notas?: string;
    },
    actorId: string,
  ): Promise<{ disponible: boolean; vigencias: VigenciaReserva[] }> {
    await this.findById(aeronaveId);
    if (!(await reservaVigenciaDisponible(this.supabase.service))) {
      throw this.reservaVigenciaNoDisponible();
    }
    const v = validarVigenciaReserva(dto);
    if (!v.ok) {
      throw new BadRequestException({ message: v.mensaje, error: v.codigo });
    }
    const cambio = await this.escribirVigenciaReserva(
      aeronaveId,
      {
        vigente_desde: v.vigente_desde,
        usd_hr_por_motor: v.usd_hr_por_motor,
        motores: v.motores,
        ...(dto.notas !== undefined ? { notas: v.notas } : {}),
      },
      actorId,
    );
    await this.alinearReservaVigente(aeronaveId, actorId);
    if (cambio) avisarCambioUtilidadesSocios();
    return this.listarVigenciasReserva(aeronaveId);
  }

  /**
   * `DELETE /v1/aircraft/:id/reserva-overhaul/vigencias/:vigenciaId`: baja
   * (soft delete: queda quién y cuándo) de UNA tarifa. La única tarifa del
   * avión no se elimina (409 `RESERVA_UNICA_TARIFA`): para dejarlo sin
   * reserva se captura en 0. El panel CONFIRMA antes (regla del cliente).
   */
  async eliminarVigenciaReserva(
    aeronaveId: string,
    vigenciaId: string,
    actorId: string,
  ): Promise<{ disponible: boolean; vigencias: VigenciaReserva[] }> {
    await this.findById(aeronaveId);
    if (!(await reservaVigenciaDisponible(this.supabase.service))) {
      throw this.reservaVigenciaNoDisponible();
    }
    const vivas = await this.filasVigenciaReserva(aeronaveId);
    const fila = vivas.find((f) => f.id === vigenciaId);
    if (!fila) {
      throw new NotFoundException({
        message: MENSAJE_RESERVA_VIGENCIA_NO_EXISTE,
        error: 'RESERVA_VIGENCIA_NO_EXISTE',
        details: { vigencia_id: vigenciaId },
      });
    }
    if (vivas.length <= 1) {
      throw new ConflictException({
        message: MENSAJE_RESERVA_UNICA_TARIFA,
        error: 'RESERVA_UNICA_TARIFA',
        details: { vigencia_id: vigenciaId },
      });
    }
    const ahora = new Date().toISOString();
    const { data, error } = await this.supabase.service
      .from(TABLA_RESERVA_VIGENCIA)
      .update({ deleted_at: ahora, deleted_by: actorId, updated_by: actorId })
      .eq('id', vigenciaId)
      .eq('aeronave_id', aeronaveId)
      .is('deleted_at', null)
      .select('id')
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) {
      throw new NotFoundException({
        message: MENSAJE_RESERVA_VIGENCIA_NO_EXISTE,
        error: 'RESERVA_VIGENCIA_NO_EXISTE',
        details: { vigencia_id: vigenciaId },
      });
    }
    this.logger.log(
      `Reserva de overhaul de ${aeronaveId}: tarifa ${String(fila.usd_hr_por_motor)} × ${String(fila.motores)} USD/hr a partir del ${String(fila.vigente_desde).slice(0, 10)} ELIMINADA por ${actorId}`,
    );
    await this.alinearReservaVigente(aeronaveId, actorId);
    avisarCambioUtilidadesSocios();
    return this.listarVigenciasReserva(aeronaveId);
  }

  /**
   * LA FICHA MANDA EN LA RESERVA DE OVERHAUL (9-nov-2026, API 0.0.131,
   * invariante 126). Pregunta de Ale: «en la edición del avión dice 200
   * dólares, pero el balance sigue multiplicando las horas por 400». Había
   * DOS lugares: `aeronave.reserva_overhaul_hr_usd` (lo que edita la oficina
   * en la ficha, «Reserva overhaul USD/hr») y `reserva_overhaul.
   * monto_por_hora_usd` (una fila por motor: lo que leen el balance y el
   * reparto vía `common/reserva-overhaul.util`), y nada los unía. Desde hoy,
   * al guardar la ficha con tarifa, CADA motor del avión queda con esa
   * tarifa (upsert por `(aeronave_id, motor_id)`; `horas_acumuladas` y
   * notas se conservan) y las filas sin motor (alta previa a los motores)
   * se retiran para no sumar de más; sin motores dados de alta, una sola
   * fila sin motor (o se actualizan las que haya). La tarifa de la ficha es
   * POR MOTOR: el Seneca lleva 55 × 2 motores, como la nota de la tabla.
   * Vacía o 0 ⇒ no se toca la tabla (su check exige > 0): quitar una reserva
   * sigue siendo decisión aparte.
   */
  private async sincronizarReservaOverhaul(
    aeronaveId: string,
    usdHr: number | null | undefined,
  ): Promise<void> {
    const tarifa = Number(usdHr);
    if (usdHr == null || !Number.isFinite(tarifa) || tarifa <= 0) return;
    const [motores, filas] = await Promise.all([
      this.supabase.service
        .from('motor')
        .select('id')
        .eq('aeronave_id', aeronaveId),
      this.supabase.service
        .from('reserva_overhaul')
        .select('id, motor_id')
        .eq('aeronave_id', aeronaveId),
    ]);
    if (motores.error) throw new Error(motores.error.message);
    if (filas.error) throw new Error(filas.error.message);
    const idsMotor = ((motores.data ?? []) as Array<{ id: string }>).map(
      (m) => m.id,
    );
    const existentes = (filas.data ?? []) as Array<{
      id: string;
      motor_id: string | null;
    }>;
    const ahora = new Date().toISOString();
    const tabla = () => this.supabase.service.from('reserva_overhaul');
    if (idsMotor.length > 0) {
      const { error } = await tabla().upsert(
        idsMotor.map((motor_id) => ({
          aeronave_id: aeronaveId,
          motor_id,
          monto_por_hora_usd: tarifa,
          updated_at: ahora,
        })),
        { onConflict: 'aeronave_id,motor_id' },
      );
      if (error) throw new Error(error.message);
      const huerfanas = existentes
        .filter((f) => f.motor_id == null || !idsMotor.includes(f.motor_id))
        .map((f) => f.id);
      if (huerfanas.length > 0) {
        const { error: eBorrar } = await tabla().delete().in('id', huerfanas);
        if (eBorrar) throw new Error(eBorrar.message);
      }
      return;
    }
    if (existentes.length > 0) {
      const { error } = await tabla()
        .update({ monto_por_hora_usd: tarifa, updated_at: ahora })
        .in(
          'id',
          existentes.map((f) => f.id),
        );
      if (error) throw new Error(error.message);
      return;
    }
    const { error } = await tabla().insert({
      aeronave_id: aeronaveId,
      motor_id: null,
      monto_por_hora_usd: tarifa,
    });
    if (error) throw new Error(error.message);
  }

  async softDelete(id: string, updatedBy: string) {
    return this.update(id, { activa: false }, updatedBy);
  }

  // ============ OWNERSHIP ============

  async listOwners(aeronaveId: string, includeHistory: boolean) {
    let q = this.supabase.service
      .from('aeronave_socio')
      .select(
        // `descontar_reserva_overhaul` (20-oct-2026, invariante 99).
        'id, socio_id, porcentaje, vigente_desde, vigente_hasta, notas, descontar_reserva_overhaul, created_at, updated_at, usuario:socio_id(nombre, email, rol, es_empresa)',
      )
      .eq('aeronave_id', aeronaveId)
      .order('vigente_desde', { ascending: false });
    // "Actuales" = vigencia real hoy (día Cancún): sin fin o fin a futuro,
    // mismo criterio que el snapshot del avión.
    if (!includeHistory)
      q = q.or(`vigente_hasta.is.null,vigente_hasta.gte.${this.hoyCancun()}`);
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    return data ?? [];
  }

  /**
   * PROPIETARIOS (19-oct-2026, invariante 95). Una fila de `aeronave_socio`
   * con el nombre del socio (para los textos). 404 con código si no existe.
   */
  private async leerOwner(ownerId: string): Promise<OwnerRow> {
    const { data, error } = await this.supabase.service
      .from('aeronave_socio')
      .select(OWNER_COLS)
      .eq('id', ownerId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) {
      throw new NotFoundException({
        message: MENSAJE_PROPIETARIO_NO_EXISTE,
        error: CODIGO_PROPIETARIO.NO_EXISTE,
      });
    }
    return filaOwner(data);
  }

  /** Todas las filas del avión (cualquier vigencia) para la suma por día. */
  private async vigenciasDelAvion(aeronaveId: string): Promise<VigenciaPct[]> {
    const { data, error } = await this.supabase.service
      .from('aeronave_socio')
      .select(OWNER_COLS)
      .eq('aeronave_id', aeronaveId);
    if (error) throw new Error(error.message);
    return ((data ?? []) as Record<string, unknown>[]).map(filaOwner);
  }

  /**
   * «Que no se pueda poner más del 100 % del avión» (19-oct-2026): con las
   * filas como quedarían, ningún día puede sumar más de 100. 400
   * `PROPIETARIO_SUMA_EXCEDE` con quiénes y qué día, sin escribir.
   */
  private assertSumaNoExcede(filas: VigenciaPct[]): void {
    const exceso = excesoPorcentaje(filas);
    if (!exceso) return;
    throw new BadRequestException({
      message: mensajeSumaExcede(exceso),
      error: CODIGO_PROPIETARIO.SUMA_EXCEDE,
      details: exceso,
    });
  }

  /** `aeronave_socio.update(patch)` por id, con los 23503/23514 en es-MX. */
  private async escribirOwner(
    ownerId: string,
    patch: Record<string, unknown>,
    nombre: string,
    desde: string,
    hasta: string | null,
  ) {
    const { data, error } = await this.supabase.service
      .from('aeronave_socio')
      .update(patch)
      .eq('id', ownerId)
      .select(
        'id, aeronave_id, socio_id, porcentaje, vigente_desde, vigente_hasta, notas, descontar_reserva_overhaul',
      )
      .maybeSingle();
    if (error) {
      if (error.code === '23503') {
        throw new BadRequestException({
          message: MENSAJE_USUARIO_NO_EXISTE,
          error: CODIGO_PROPIETARIO.USUARIO_NO_EXISTE,
        });
      }
      if (error.code === '23514') {
        throw new BadRequestException({
          message: mensajeHastaAntesDelInicio(nombre, desde, hasta ?? desde),
          error: CODIGO_PROPIETARIO.VIGENCIA_INVALIDA,
        });
      }
      throw new Error(error.message);
    }
    if (!data) {
      throw new NotFoundException({
        message: MENSAJE_PROPIETARIO_NO_EXISTE,
        error: CODIGO_PROPIETARIO.NO_EXISTE,
      });
    }
    return data;
  }

  /**
   * Alta de un propietario. Con `sustituye_a` (invariante 95) los
   * propietarios nombrados terminan el día ANTERIOR a `vigente_desde`: se
   * valida TODO antes de escribir (ids del mismo avión, ninguno que haya
   * empezado después de ese día) y, ya insertado el nuevo, se cierran uno a
   * uno. Respuesta ADITIVA: `sustituidos: [{id, vigente_hasta}]`.
   */
  async createOwner(
    aeronaveId: string,
    dto: CreateAeronaveSocioDto,
    createdBy: string,
  ) {
    await this.findById(aeronaveId);
    const desde = diaDeDate(dto.vigente_desde);
    const hasta = dto.vigente_hasta ? diaDeDate(dto.vigente_hasta) : null;
    const vigencia = errorVigencia('Este propietario', desde, hasta);
    if (vigencia) {
      throw new BadRequestException({
        message: vigencia,
        error: CODIGO_PROPIETARIO.VIGENCIA_INVALIDA,
      });
    }
    let cerrar: { id: string; hasta: string }[] = [];
    if (dto.sustituye_a && dto.sustituye_a.length > 0) {
      const ids = [...new Set(dto.sustituye_a)];
      const { data, error } = await this.supabase.service
        .from('aeronave_socio')
        .select(OWNER_COLS)
        .in('id', ids);
      if (error) throw new Error(error.message);
      const filas = ((data ?? []) as Record<string, unknown>[]).map(filaOwner);
      const plan = planSustitucion(aeronaveId, desde, ids, filas);
      if (!plan.ok) {
        throw new BadRequestException({
          message: plan.message,
          error: plan.code,
        });
      }
      cerrar = plan.cerrar;
    }
    // La suma por día con las filas COMO QUEDARÍAN (los sustituidos ya
    // recortados) y el nuevo: nunca más del 100 %.
    const hastaPorId = new Map(cerrar.map((c) => [c.id, c.hasta]));
    const resultantes = (await this.vigenciasDelAvion(aeronaveId)).map((f) =>
      hastaPorId.has(f.id) ? { ...f, vigente_hasta: hastaPorId.get(f.id)! } : f,
    );
    this.assertSumaNoExcede([
      ...resultantes,
      {
        id: 'nuevo',
        nombre: 'El nuevo propietario',
        porcentaje: dto.porcentaje,
        vigente_desde: desde,
        vigente_hasta: hasta,
      },
    ]);
    const { data, error } = await this.supabase.service
      .from('aeronave_socio')
      .insert({
        aeronave_id: aeronaveId,
        socio_id: dto.socio_id,
        porcentaje: dto.porcentaje,
        vigente_desde: desde,
        vigente_hasta: hasta ?? undefined,
        notas: dto.notas,
        // RESERVA POR SOCIO (20-oct-2026, invariante 99): default false.
        ...(dto.descontar_reserva_overhaul !== undefined
          ? { descontar_reserva_overhaul: dto.descontar_reserva_overhaul }
          : {}),
        created_by: createdBy,
        updated_by: createdBy,
      })
      .select(
        'id, socio_id, porcentaje, vigente_desde, vigente_hasta, notas, descontar_reserva_overhaul',
      )
      .maybeSingle();
    if (error) {
      if (error.code === '23503') {
        throw new BadRequestException({
          message: MENSAJE_USUARIO_NO_EXISTE,
          error: CODIGO_PROPIETARIO.USUARIO_NO_EXISTE,
        });
      }
      throw new Error(error.message);
    }
    const sustituidos: { id: string; vigente_hasta: string }[] = [];
    for (const c of cerrar) {
      const { error: e } = await this.supabase.service
        .from('aeronave_socio')
        .update({ vigente_hasta: c.hasta, updated_by: createdBy })
        .eq('id', c.id);
      if (e) throw new Error(e.message);
      sustituidos.push({ id: c.id, vigente_hasta: c.hasta });
    }
    return { ...(data as Record<string, unknown>), sustituidos };
  }

  /**
   * Corrección de una fila: persona (`socio_id`), porcentaje, primer y
   * último día (`vigente_hasta: null` = reabrir) y notas. La vigencia se
   * valida contra la fila VIGENTE antes de escribir (texto con el nombre);
   * el CHECK de la BD queda de respaldo.
   */
  async updateOwner(
    ownerId: string,
    dto: UpdateAeronaveSocioDto,
    updatedBy: string,
  ) {
    if (Object.keys(dto).length === 0) {
      throw new BadRequestException('Empty patch');
    }
    const actual = await this.leerOwner(ownerId);
    const patch: Record<string, unknown> = { updated_by: updatedBy };
    if (dto.socio_id !== undefined) patch.socio_id = dto.socio_id;
    if (dto.porcentaje !== undefined) patch.porcentaje = dto.porcentaje;
    if (dto.vigente_desde !== undefined)
      patch.vigente_desde = diaDeDate(dto.vigente_desde);
    if (dto.vigente_hasta !== undefined)
      patch.vigente_hasta =
        dto.vigente_hasta === null ? null : diaDeDate(dto.vigente_hasta);
    if (dto.notas !== undefined) patch.notas = dto.notas;
    // RESERVA POR SOCIO (20-oct-2026, invariante 99).
    if (dto.descontar_reserva_overhaul !== undefined)
      patch.descontar_reserva_overhaul = dto.descontar_reserva_overhaul;

    const desde =
      (patch.vigente_desde as string | undefined) ?? actual.vigente_desde;
    const hasta =
      'vigente_hasta' in patch
        ? (patch.vigente_hasta as string | null)
        : actual.vigente_hasta;
    const vigencia = errorVigencia(actual.nombre, desde, hasta);
    if (vigencia) {
      throw new BadRequestException({
        message: vigencia,
        error: CODIGO_PROPIETARIO.VIGENCIA_INVALIDA,
      });
    }
    // Un cambio de porcentaje o de fechas no puede dejar un día por encima
    // del 100 % (la fila se evalúa como quedaría).
    if (
      patch.porcentaje !== undefined ||
      patch.vigente_desde !== undefined ||
      'vigente_hasta' in patch
    ) {
      const filas = (await this.vigenciasDelAvion(actual.aeronave_id)).map(
        (f) =>
          f.id === ownerId
            ? {
                ...f,
                porcentaje:
                  (patch.porcentaje as number | undefined) ?? f.porcentaje,
                vigente_desde: desde,
                vigente_hasta: hasta,
              }
            : f,
      );
      this.assertSumaNoExcede(filas);
    }
    return this.escribirOwner(ownerId, patch, actual.nombre, desde, hasta);
  }

  /**
   * «Quitar» = cerrar el régimen con su ÚLTIMO día (`hasta`, día de pared;
   * sin él, HOY en Cancún — antes era el día UTC del servidor). Un último día
   * anterior al primero es 400 con la salida (borrarlo si se agregó por
   * error); el historial se conserva.
   */
  async closeOwner(
    ownerId: string,
    hasta: string | undefined,
    updatedBy: string,
  ) {
    const dia = hasta ?? this.hoyCancun();
    if (!esDia(dia)) {
      throw new BadRequestException({
        message: MENSAJE_FECHA_INVALIDA,
        error: CODIGO_PROPIETARIO.FECHA_INVALIDA,
      });
    }
    const actual = await this.leerOwner(ownerId);
    if (dia < actual.vigente_desde) {
      throw new BadRequestException({
        message: mensajeHastaAntesDelInicio(
          actual.nombre,
          actual.vigente_desde,
          dia,
        ),
        error: CODIGO_PROPIETARIO.VIGENCIA_INVALIDA,
      });
    }
    return this.escribirOwner(
      ownerId,
      { vigente_hasta: dia, updated_by: updatedBy },
      actual.nombre,
      actual.vigente_desde,
      dia,
    );
  }

  /**
   * «Se agregó por error»: borra la fila del historial (`permanente=true`;
   * la UI confirma). Los repartos de los meses en que figuraba cambian: por
   * eso NO es la salida para un socio que sí fue dueño (ese se CIERRA).
   */
  async deleteOwner(ownerId: string) {
    const actual = await this.leerOwner(ownerId);
    const { error } = await this.supabase.service
      .from('aeronave_socio')
      .delete()
      .eq('id', ownerId);
    if (error) throw new Error(error.message);
    return { ok: true, eliminado: actual };
  }

  // ============ Seguros ============

  async listSeguros(aeronaveId: string) {
    await this.findById(aeronaveId);
    const { data, error } = await this.supabase.service
      .from('aeronave_seguro')
      .select(SEGURO_COLS)
      .eq('aeronave_id', aeronaveId)
      .order('vigente_hasta', { ascending: false });
    if (error) throw new Error(error.message);
    return data ?? [];
  }

  async createSeguro(
    aeronaveId: string,
    dto: CreateAeronaveSeguroDto,
    userId: string,
  ) {
    await this.findById(aeronaveId);
    const { data, error } = await this.supabase.service
      .from('aeronave_seguro')
      .insert({
        aeronave_id: aeronaveId,
        aseguradora: dto.aseguradora,
        num_poliza: dto.num_poliza,
        cobertura: dto.cobertura ?? null,
        suma_asegurada_usd: dto.suma_asegurada_usd ?? null,
        prima_usd: dto.prima_usd ?? null,
        vigente_desde: dto.vigente_desde.toISOString().slice(0, 10),
        vigente_hasta: dto.vigente_hasta.toISOString().slice(0, 10),
        archivo_url: dto.archivo_url ?? null,
        notas: dto.notas ?? null,
        created_by: userId,
        updated_by: userId,
      })
      .select(SEGURO_COLS)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data;
  }

  async updateSeguro(
    seguroId: string,
    dto: UpdateAeronaveSeguroDto,
    userId: string,
  ) {
    // Para limpiar el archivo anterior del bucket al reemplazar/quitar.
    const { data: previo, error: prevErr } = await this.supabase.service
      .from('aeronave_seguro')
      .select('archivo_url')
      .eq('id', seguroId)
      .maybeSingle();
    if (prevErr) throw new Error(prevErr.message);
    if (!previo) throw new NotFoundException(`Seguro ${seguroId} not found`);

    const patch: Record<string, unknown> = { updated_by: userId };
    if (dto.aseguradora !== undefined) patch.aseguradora = dto.aseguradora;
    if (dto.num_poliza !== undefined) patch.num_poliza = dto.num_poliza;
    if (dto.cobertura !== undefined) patch.cobertura = dto.cobertura;
    if (dto.suma_asegurada_usd !== undefined)
      patch.suma_asegurada_usd = dto.suma_asegurada_usd;
    if (dto.prima_usd !== undefined) patch.prima_usd = dto.prima_usd;
    if (dto.vigente_desde !== undefined)
      patch.vigente_desde = dto.vigente_desde.toISOString().slice(0, 10);
    if (dto.vigente_hasta !== undefined)
      patch.vigente_hasta = dto.vigente_hasta.toISOString().slice(0, 10);
    if (dto.archivo_url !== undefined) patch.archivo_url = dto.archivo_url;
    if (dto.notas !== undefined) patch.notas = dto.notas;

    const { data, error } = await this.supabase.service
      .from('aeronave_seguro')
      .update(patch)
      .eq('id', seguroId)
      .select(SEGURO_COLS)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw new NotFoundException(`Seguro ${seguroId} not found`);
    // Reemplazo/retiro del adjunto: borrar el anterior del bucket
    // (best-effort, mismo patrón que expirations.update).
    const anterior = previo.archivo_url as string | null;
    if (
      dto.archivo_url !== undefined &&
      anterior &&
      anterior !== dto.archivo_url
    ) {
      const { error: stErr } = await this.supabase.service.storage
        .from('documentos-flota')
        .remove([anterior]);
      if (stErr) {
        this.logger.warn(
          `No se pudo borrar la póliza anterior del seguro ${seguroId}: ${stErr.message}`,
        );
      }
    }
    return data;
  }

  async deleteSeguro(seguroId: string) {
    const { data: previo } = await this.supabase.service
      .from('aeronave_seguro')
      .select('archivo_url')
      .eq('id', seguroId)
      .maybeSingle();
    const { error } = await this.supabase.service
      .from('aeronave_seguro')
      .delete()
      .eq('id', seguroId);
    if (error) throw new Error(error.message);
    const path = previo?.archivo_url as string | null | undefined;
    if (path) {
      const { error: stErr } = await this.supabase.service.storage
        .from('documentos-flota')
        .remove([path]);
      if (stErr) {
        this.logger.warn(
          `No se pudo borrar la póliza del seguro ${seguroId}: ${stErr.message}`,
        );
      }
    }
    return { ok: true };
  }

  /**
   * URL firmada (1 h) de la copia de la póliza. Mismo contrato que
   * expirations.archivoSignedUrl: el bucket es privado y el panel pide la
   * URL al momento de VER, nunca la persiste.
   */
  async seguroArchivoSignedUrl(seguroId: string): Promise<{ url: string }> {
    const { data, error } = await this.supabase.service
      .from('aeronave_seguro')
      .select('archivo_url')
      .eq('id', seguroId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw new NotFoundException(`Seguro ${seguroId} not found`);
    const path = data.archivo_url as string | null;
    if (!path) {
      throw new NotFoundException('Este seguro no tiene archivo adjunto');
    }
    const { data: signed, error: signErr } = await this.supabase.service.storage
      .from('documentos-flota')
      .createSignedUrl(path, 3600);
    if (signErr || !signed?.signedUrl) {
      throw new NotFoundException(
        `No se pudo firmar el archivo: ${signErr?.message ?? 'sin URL'}`,
      );
    }
    return { url: signed.signedUrl };
  }

  // ============ Discrepancias (squawks) ============

  // Columna OPCIONAL `client_request_id` (migración 20260910000002): mientras
  // no exista, los selects la omiten (la respuesta trae null) y el alta no es
  // idempotente — comportamiento de hoy. Se activa sola en ≤ 10 min.
  private conClientRequestDiscrepancia(): Promise<boolean> {
    return columnaOpcional(
      this.supabase.service,
      'aeronave_discrepancia',
      'client_request_id',
      {
        mensajeAusente:
          'Columna aeronave_discrepancia.client_request_id no existe todavía: squawks sin idempotencia hasta aplicar la migración 20260910000002',
      },
    ).disponible();
  }

  private async discrepanciaCols(): Promise<string> {
    return (await this.conClientRequestDiscrepancia())
      ? `${DISCREPANCIA_COLS}, client_request_id`
      : DISCREPANCIA_COLS;
  }

  /**
   * Squawk ya creado con esa llave de idempotencia EN ESE AVIÓN (o null).
   * Acotado al avión: una llave reutilizada en otro avión nunca devuelve un
   * reporte ajeno (el insert choca en 23505 → 409 CLIENT_REQUEST_ID_EN_USO).
   */
  private async discrepanciaPorClientRequest(
    aeronaveId: string,
    key: string,
  ): Promise<Record<string, unknown> | null> {
    const { data, error } = await this.supabase.service
      .from('aeronave_discrepancia')
      .select(await this.discrepanciaCols())
      .eq('client_request_id', key)
      .eq('aeronave_id', aeronaveId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return (data as Record<string, unknown> | null) ?? null;
  }

  async listDiscrepancias(aeronaveId: string) {
    await this.findById(aeronaveId);
    const { data, error } = await this.supabase.service
      .from('aeronave_discrepancia')
      .select(await this.discrepanciaCols())
      .eq('aeronave_id', aeronaveId)
      .order('fecha_reporte', { ascending: false });
    if (error) throw new Error(error.message);
    return ((data ?? []) as unknown as Array<Record<string, unknown>>).map(
      (d) => ({
        ...d,
        client_request_id: (d.client_request_id as string | null) ?? null,
      }),
    );
  }

  /**
   * Alta de un squawk. IDEMPOTENTE por `client_request_id` (10-sep-2026,
   * B2): la misma llave devuelve el reporte YA creado (200,
   * `idempotente:true`) sin re-validar ni re-insertar (pre-check por llave o
   * 23505 sobre uq_discrepancia_client_request). No avisa a nadie en ningún
   * camino (los avisos de squawk viven en la asignación de vuelos).
   */
  async createDiscrepancia(
    aeronaveId: string,
    dto: CreateDiscrepanciaDto,
    userId: string,
  ) {
    const key =
      dto.client_request_id && (await this.conClientRequestDiscrepancia())
        ? dto.client_request_id
        : null;
    if (key) {
      const ya = await this.discrepanciaPorClientRequest(aeronaveId, key);
      if (ya) return this.discrepanciaIdempotente(ya, key);
    }
    await this.findById(aeronaveId);
    const estado = dto.estado ?? 'ABIERTA';
    const { data, error } = await this.supabase.service
      .from('aeronave_discrepancia')
      .insert({
        aeronave_id: aeronaveId,
        vuelo_id: dto.vuelo_id ?? null,
        descripcion: dto.descripcion,
        severidad: dto.severidad ?? 'MEDIA',
        estado,
        reportado_por: userId,
        fecha_reporte: dto.fecha_reporte ?? null,
        resolucion: dto.resolucion ?? null,
        fecha_resolucion:
          estado === 'RESUELTA'
            ? (dto.fecha_resolucion ?? new Date().toISOString().slice(0, 10))
            : null,
        resuelto_por: estado === 'RESUELTA' ? userId : null,
        notas: dto.notas ?? null,
        // Llave SOLO cuando viaja y la columna existe (insert de siempre si no).
        ...(key ? { client_request_id: key } : {}),
        created_by: userId,
        updated_by: userId,
      })
      .select(await this.discrepanciaCols())
      .maybeSingle();
    if (error) {
      // Carrera con la misma llave (dos flushes del outbox): el primero gana.
      if (
        error.code === '23505' &&
        key &&
        error.message.includes(UQ_DISCREPANCIA_CLIENT_REQUEST)
      ) {
        const ya = await this.discrepanciaPorClientRequest(aeronaveId, key);
        if (ya) return this.discrepanciaIdempotente(ya, key);
        // La llave pertenece a un reporte de OTRO avión: ni la fila ajena
        // ni un 500 (el outbox lo reintentaría para siempre).
        throw clientRequestIdEnUso('reporte', key);
      }
      throw new Error(error.message);
    }
    return {
      ...(data as unknown as Record<string, unknown>),
      client_request_id: key,
      idempotente: false as const,
    };
  }

  /** Replay del alta: misma fila, sin re-insertar ni avisar (200). */
  private discrepanciaIdempotente(fila: Record<string, unknown>, key: string) {
    this.logger.log(
      `Squawk idempotente: reintento con client_request_id ${key} → se devuelve el existente ${String(fila.id)} (sin duplicar).`,
    );
    return { ...fila, client_request_id: key, idempotente: true as const };
  }

  /**
   * Edición/resolución. `if_updated_at` (10-sep-2026, B1): CAS sobre
   * updated_at (la tabla SÍ tiene trigger) → 409 CONFLICTO_VERSION con la
   * fila viva si alguien lo modificó después de la lectura del cliente.
   * `client_request_id` del DTO se IGNORA (se fija solo al crear).
   */
  async updateDiscrepancia(
    id: string,
    dto: UpdateDiscrepanciaDto,
    userId: string,
  ) {
    const ifUpdatedAt = dto.if_updated_at ?? null;
    const patch: Record<string, unknown> = { updated_by: userId };
    if (dto.descripcion !== undefined) patch.descripcion = dto.descripcion;
    if (dto.severidad !== undefined) patch.severidad = dto.severidad;
    if (dto.vuelo_id !== undefined) patch.vuelo_id = dto.vuelo_id;
    if (dto.fecha_reporte !== undefined)
      patch.fecha_reporte = dto.fecha_reporte;
    if (dto.resolucion !== undefined) patch.resolucion = dto.resolucion;
    if (dto.notas !== undefined) patch.notas = dto.notas;
    if (dto.estado !== undefined) {
      patch.estado = dto.estado;
      // Al resolver, sella quién y cuándo (si no se especifica fecha).
      if (dto.estado === 'RESUELTA') {
        patch.resuelto_por = userId;
        patch.fecha_resolucion =
          dto.fecha_resolucion ?? new Date().toISOString().slice(0, 10);
      }
    }
    if (dto.fecha_resolucion !== undefined)
      patch.fecha_resolucion = dto.fecha_resolucion;

    const cols = await this.discrepanciaCols();
    const { data, error } = await aplicarCas(
      this.supabase.service
        .from('aeronave_discrepancia')
        .update(patch)
        .eq('id', id),
      ifUpdatedAt,
    )
      .select(cols)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) {
      if (!ifUpdatedAt)
        throw new NotFoundException(`Discrepancia ${id} not found`);
      const { data: vivo, error: vErr } = await this.supabase.service
        .from('aeronave_discrepancia')
        .select(cols)
        .eq('id', id)
        .maybeSingle();
      if (vErr) throw new Error(vErr.message);
      if (!vivo) throw new NotFoundException(`Discrepancia ${id} not found`);
      throw conflictoVersion({
        entidad: 'reporte',
        actual: vivo as unknown as Record<string, unknown>,
        enviado: ifUpdatedAt,
      });
    }
    return data;
  }

  async deleteDiscrepancia(id: string) {
    const { error } = await this.supabase.service
      .from('aeronave_discrepancia')
      .delete()
      .eq('id', id);
    if (error) throw new Error(error.message);
    return { ok: true };
  }

  async listOverhaulReserves(aeronaveId: string) {
    await this.findById(aeronaveId);
    const { data, error } = await this.supabase.service
      .from('reserva_overhaul')
      .select(
        'id, motor_id, monto_por_hora_usd, horas_acumuladas, notas, motor:motor_id(posicion, numero_serie)',
      )
      .eq('aeronave_id', aeronaveId);
    if (error) throw new Error(error.message);
    // Horas mostradas = base manual + voladas derivadas de escalas (ver horasVoladas).
    const voladas = await this.horasVoladas(aeronaveId);
    return (data ?? []).map((r) => ({
      ...r,
      horas_acumuladas: Number(
        (Number(r.horas_acumuladas ?? 0) + voladas).toFixed(2),
      ),
    }));
  }

  // ============ Imagenes ============

  async listImagenes(aeronaveId: string) {
    await this.findById(aeronaveId);
    const { data, error } = await this.supabase.service
      .from('aeronave_imagen')
      .select(IMAGEN_COLS)
      .eq('aeronave_id', aeronaveId)
      .order('orden', { ascending: true })
      .order('created_at', { ascending: true });
    if (error) throw new Error(error.message);
    return data ?? [];
  }

  async createImagen(
    aeronaveId: string,
    dto: CreateAeronaveImagenDto,
    userId: string,
  ) {
    await this.findById(aeronaveId);

    // Si es_principal=true, desmarcamos cualquier otra previa (unique index lo
    // exige y damos UX consistente sin pedir al frontend hacer dos llamadas).
    if (dto.es_principal) {
      await this.unsetPrincipal(aeronaveId);
    }

    // Si no hay imagenes todavia, esta automaticamente es la principal.
    const existing = (await this.listImagenes(aeronaveId)) as {
      orden: number;
    }[];
    const esPrincipal = dto.es_principal ?? existing.length === 0;
    const nextOrden =
      existing.length > 0 ? Math.max(...existing.map((i) => i.orden)) + 1 : 0;

    const { data, error } = await this.supabase.service
      .from('aeronave_imagen')
      .insert({
        aeronave_id: aeronaveId,
        storage_path: dto.storage_path,
        url: dto.url,
        alt_text: dto.alt_text,
        es_principal: esPrincipal,
        orden: nextOrden,
        size_bytes: dto.size_bytes,
        content_type: dto.content_type,
        created_by: userId,
        updated_by: userId,
      })
      .select(IMAGEN_COLS)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data!;
  }

  async updateImagen(
    imagenId: string,
    dto: UpdateAeronaveImagenDto,
    userId: string,
  ) {
    if (Object.keys(dto).length === 0) {
      throw new BadRequestException('Empty patch');
    }

    // Cargamos primero para resolver aeronave_id antes de tocar principales.
    const { data: current, error: currentErr } = await this.supabase.service
      .from('aeronave_imagen')
      .select('id, aeronave_id, es_principal')
      .eq('id', imagenId)
      .maybeSingle();
    if (currentErr) throw new Error(currentErr.message);
    if (!current) throw new NotFoundException(`imagen ${imagenId} not found`);

    // Si vamos a marcar como principal, desmarcamos las otras.
    if (dto.es_principal === true && !current.es_principal) {
      await this.unsetPrincipal(current.aeronave_id as string);
    }
    // Etiqueta del PDF (EXTERIOR/INTERIOR): única por aeronave — se limpia
    // de la imagen que la tuviera antes (índice único parcial en BD).
    if (dto.etiqueta === 'EXTERIOR' || dto.etiqueta === 'INTERIOR') {
      await this.supabase.service
        .from('aeronave_imagen')
        .update({ etiqueta: null, updated_by: userId })
        .eq('aeronave_id', current.aeronave_id as string)
        .eq('etiqueta', dto.etiqueta);
    }

    const patch: Record<string, unknown> = { updated_by: userId };
    if (dto.alt_text !== undefined) patch.alt_text = dto.alt_text;
    if (dto.orden !== undefined) patch.orden = dto.orden;
    if (dto.es_principal !== undefined) patch.es_principal = dto.es_principal;
    if (dto.etiqueta !== undefined) patch.etiqueta = dto.etiqueta;

    const { data, error } = await this.supabase.service
      .from('aeronave_imagen')
      .update(patch)
      .eq('id', imagenId)
      .select(IMAGEN_COLS)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw new NotFoundException(`imagen ${imagenId} not found`);
    return data;
  }

  async deleteImagen(imagenId: string) {
    const { data: current, error: currentErr } = await this.supabase.service
      .from('aeronave_imagen')
      .select('id, aeronave_id, storage_path, es_principal')
      .eq('id', imagenId)
      .maybeSingle();
    if (currentErr) throw new Error(currentErr.message);
    if (!current) throw new NotFoundException(`imagen ${imagenId} not found`);

    // 1. Borramos el archivo del bucket (best-effort; si falla, no bloqueamos
    //    el delete de la fila para no dejar registros huerfanos).
    const { error: storageErr } = await this.supabase.service.storage
      .from(IMAGENES_BUCKET)
      .remove([current.storage_path as string]);
    if (storageErr) {
      console.warn(
        `Could not remove storage object ${current.storage_path}: ${storageErr.message}`,
      );
    }

    // 2. Borramos la fila.
    const { error } = await this.supabase.service
      .from('aeronave_imagen')
      .delete()
      .eq('id', imagenId);
    if (error) throw new Error(error.message);

    // 3. Si era la principal, promovemos a la siguiente (la de menor orden).
    if (current.es_principal) {
      const next = await this.listImagenes(current.aeronave_id as string);
      if (next.length > 0) {
        await this.supabase.service
          .from('aeronave_imagen')
          .update({ es_principal: true })
          .eq('id', next[0].id);
      }
    }

    return { ok: true };
  }

  private async unsetPrincipal(aeronaveId: string): Promise<void> {
    const { error } = await this.supabase.service
      .from('aeronave_imagen')
      .update({ es_principal: false })
      .eq('aeronave_id', aeronaveId)
      .eq('es_principal', true);
    if (error) throw new Error(error.message);
  }
}
