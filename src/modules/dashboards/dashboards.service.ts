import { cierreMesDisponible } from '../../common/cierre-mes-disponible.util';
import { colPeriodoContable } from '../../common/filtro-periodo-contable.util';
import {
  COLUMNA_UNIDAD_NEGOCIO,
  UNIDAD_TIENDA,
} from '../../common/unidad-negocio.util';
import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import {
  corteTs,
  exigirPeriodoDesdeInicio,
  inicioOficialDe,
} from '../../common/inicio-oficial.util';
import { ConfiguracionService } from '../configuracion/configuracion.service';
import {
  categoriaFueraDelAvion,
  ladoPagoVendedor,
} from '../../common/categoria-gasto.util';
import {
  expandirConReparto,
  fetchRepartos,
} from '../../common/gasto-reparto.util';
import { SupabaseService } from '../supabase/supabase.service';
// AFAC POR VUELO (16-oct-2026, invariante 90): un PERMISO marcado «Pago de
// AFAC» lo paga VuelaTour ⇒ bloque de EMPRESA, no el gasto de su avión.
import {
  afacRealDisponible,
  colPagoAfac,
} from '../../common/afac-real-disponible.util';
import { esPagoAfac } from '../../common/afac-real.util';
import { ProfitSharingService } from '../profit-sharing/profit-sharing.service';
import {
  PyservicesService,
  type TablaColumnaPayload,
} from '../pyservices/pyservices.service';
import type {
  GastosQuery,
  HorasPilotoQuery,
  OperativoQuery,
  OverviewQuery,
  TarjetasQuery,
} from './dto/dashboards.dto';

const ABIERTOS = ['SOLICITUD', 'COTIZADO', 'CONFIRMADO', 'EN_VUELO'];

/** Límite informativo de horas de vuelo por piloto al mes (doc 5.10 / 5.6). */
const LIMITE_HORAS_MES = 90;

interface VueloPeriodoRow {
  estado: string;
  cliente_id: string;
  monto_total_usd: string | null;
}

interface VueloOpsRow {
  id: string;
  estado: string;
  fecha_solicitud: string | null;
  fecha_vuelo: string | null;
}

interface GastoRow {
  id?: string;
  /** Clon parcial del reparto manual (gasto_reparto). */
  es_reparto_parcial?: boolean;
  aeronave_id: string | null;
  usuario_captura_id: string | null;
  categoria: string;
  monto: string | number;
  moneda: string;
  tc_gasto: string | null;
  medio_pago: string | null;
  tarjeta_terminacion: string | null;
  /** Marca «Pago de AFAC» (invariante 90; detrás de la sonda). */
  es_pago_afac?: boolean | null;
}

interface VueloHorasRow {
  id: string;
  aeronave_id: string | null;
  piloto_id: string | null;
  monto_total_usd: string | null;
  cobrado: boolean;
}

interface EscalaTacoRow {
  vuelo_id: string;
  taco_salida: string | number | null;
  taco_llegada: string | number | null;
}

@Injectable()
export class DashboardsService {
  constructor(
    private readonly supabase: SupabaseService,
    private readonly profitSharing: ProfitSharingService,
    private readonly pyservices: PyservicesService,
    // INICIO OFICIAL (16-oct-2026, invariante 86). @Optional y ÚLTIMO (los
    // specs construyen por posición; sin él ⇒ como 0.0.83).
    @Optional()
    private readonly configuracion?: ConfiguracionService,
  ) {}

  /**
   * INICIO OFICIAL (invariante 86, forma R): el periodo de los 5 tableros
   * sube al inicio; uno anterior ⇒ 400 `PERIODO_ANTES_DEL_INICIO`.
   */
  private async periodoOficial<T extends { desde: string; hasta: string }>(
    q: T,
  ): Promise<T> {
    const p = exigirPeriodoDesdeInicio(
      q.desde,
      q.hasta,
      await inicioOficialDe(this.configuracion),
    );
    return p.desde === q.desde ? q : { ...q, desde: p.desde };
  }

  /** Horas por piloto en Excel (mismos datos del tablero). */
  async horasPilotoXlsx(q: HorasPilotoQuery): Promise<Buffer> {
    const r = await this.horasPiloto(q);
    const columnas: TablaColumnaPayload[] = [
      { label: 'Piloto' },
      { label: 'Horas (periodo)', tipo: 'numero' },
      { label: 'Vuelos (periodo)', tipo: 'entero' },
      { label: 'Horas mes actual', tipo: 'numero' },
      { label: 'Límite mes', tipo: 'numero' },
      { label: 'Restantes mes', tipo: 'numero' },
      { label: 'Excede límite' },
    ];
    const filas = r.pilotos.map((p) => [
      p.nombre,
      p.horas_periodo,
      p.vuelos_periodo,
      p.horas_mes_actual,
      p.limite_horas_mes,
      p.horas_restantes_mes,
      p.excede_limite ? 'Sí' : 'No',
    ]);
    const totales = [
      'TOTAL',
      r.resumen.horas_periodo_total,
      null,
      null,
      null,
      null,
      null,
    ];
    return this.pyservices.generateTablaXlsx({
      titulo: 'Horas por piloto',
      subtitulo: `Periodo ${r.periodo.desde} a ${r.periodo.hasta} · límite informativo ${LIMITE_HORAS_MES} hrs/mes`,
      columnas,
      filas,
      totales,
    });
  }

  /** Tablero ejecutivo: financiero del periodo + pipeline operativo + top clientes. */
  async overview(qPedido: OverviewQuery) {
    if (qPedido.desde > qPedido.hasta) {
      throw new BadRequestException('desde no puede ser posterior a hasta');
    }
    const q = await this.periodoOficial(qPedido);

    const [profit, abiertos, vuelosPeriodo] = await Promise.all([
      this.profitSharing.compute({ desde: q.desde, hasta: q.hasta }),
      this.fetchEstadosAbiertos(),
      this.fetchVuelosPeriodo(q.desde, q.hasta),
    ]);

    // Financiero: se agrega del motor de reparto.
    let ingresosCobrados = 0;
    // "Pendiente de cobro" = deuda REAL del cliente (avión + TUAS/extras/
    // pernocta + IVA), misma fórmula que el pre-cierre (pendiente_bruto_usd
    // del reparto). `pendiente_cobro_usd` es SOLO la parte del avión (lo que
    // le falta al avión para repartir): sumarla aquí contradecía el
    // pre-cierre y escondía deuda. Va ADITIVA como *_avion_usd.
    let ingresosPendientes = 0;
    let ingresosPendientesAvion = 0;
    // Parte VuelaTour cobrada (TUAS/extras/pernocta + IVA), informativa:
    // cobrado_usd es la venta del avión; con esto se ve el bruto cobrado.
    let otrosIngresosVuelatour = 0;
    let gastos = 0;
    let comisiones = 0;
    let saldo = 0;
    // OTROS INGRESOS DE LOS AVIONES (13-oct-2026, API 0.0.75, invariante 67):
    // ingresos registrados en Ingresos con un avión, que el saldo del reparto
    // YA suma. Van APARTE de `ingresos_cobrados_usd` (que sigue siendo SOLO la
    // venta) para que la identidad de la invariante 50 siga leyéndose en
    // pantalla: ingresos_cobrados_usd + otros_ingresos_aviones_usd −
    // gastos_totales_usd == saldo_disponible_usd, por avión y en el resumen.
    let otrosIngresosAviones = 0;
    const porAvion = profit.aviones.map((a) => {
      // COMISIONES A CARGO DEL AVIÓN (invariante 50, desde sep-2026): el
      // saldo del reparto ya las descontó (cobrado − comisiones − gastos),
      // así que también van en «Gastos» — si no, Ingresos − Gastos ≠ Saldo
      // por ese monto en el KPI y en la tabla por avión. Antes de la
      // vigencia valen 0 (nada cambia en meses viejos). LA RESERVA DE
      // OVERHAUL RESTA EN LA CASCADA (9-nov-2026, invariante 125; del 20-oct
      // al 6-nov solo se informaba y rompía la identidad): va en «Gastos» y
      // `saldo_disponible_usd` ya la descontó, así ingresos + otros − gastos
      // == saldo cuadra al centavo.
      const comisionesAvion = a.ingresos.comisiones_venta_usd ?? 0;
      const gastosAvion =
        a.gastos.directos_usd +
        // COMBUSTIBLE (23-oct-2026, invariante 104): ya no está en directos.
        a.gastos.combustible_usd +
        a.gastos.indirectos_usd +
        a.gastos.permisos_usd +
        a.gastos.otros_prorrateados_usd +
        a.reserva_overhaul_usd +
        comisionesAvion;
      const otrosAvion = a.ingresos.otros_ingresos_avion_usd ?? 0;
      otrosIngresosAviones += otrosAvion;
      ingresosCobrados += a.ingresos.cobrado_usd;
      ingresosPendientes += a.ingresos.pendiente_bruto_usd;
      ingresosPendientesAvion += a.ingresos.pendiente_cobro_usd;
      otrosIngresosVuelatour += a.ingresos.otros_ingresos_vuelatour_usd;
      gastos += gastosAvion;
      comisiones += comisionesAvion;
      saldo += a.saldo_disponible_usd;
      return {
        aeronave_id: a.aeronave.id,
        matricula: a.aeronave.matricula,
        modelo: a.aeronave.modelo,
        vuelos: a.ingresos.vuelos_cobrados + a.ingresos.vuelos_pendientes,
        ingresos_cobrado_usd: a.ingresos.cobrado_usd,
        gastos_usd: round2(gastosAvion),
        saldo_usd: a.saldo_disponible_usd,
        // ADITIVO (6-oct-2026): de `gastos_usd`, las comisiones que absorbe
        // el avión (parte de la bancaria + el pago REAL del vendedor desde
        // el API 0.0.74, invariante 61; hasta el 0.0.73, su provisión).
        comisiones_usd: round2(comisionesAvion),
        // ADITIVO (13-oct-2026, API 0.0.75, invariante 67), ÚLTIMA llave:
        // otros ingresos del avión que su saldo ya suma (ingresos + otros −
        // gastos == saldo).
        otros_ingresos_avion_usd: round2(otrosAvion),
      };
    });

    // Pipeline operativo (estado actual, sin filtro de fecha).
    const pipeline = { solicitud: 0, cotizado: 0, confirmado: 0, en_vuelo: 0 };
    for (const e of abiertos) {
      if (e === 'SOLICITUD') pipeline.solicitud += 1;
      else if (e === 'COTIZADO') pipeline.cotizado += 1;
      else if (e === 'CONFIRMADO') pipeline.confirmado += 1;
      else if (e === 'EN_VUELO') pipeline.en_vuelo += 1;
    }

    // Vuelos del periodo: completados / cancelados + top clientes.
    let completados = 0;
    let cancelados = 0;
    const porCliente = new Map<string, { total: number; vuelos: number }>();
    for (const v of vuelosPeriodo) {
      if (v.estado === 'COMPLETADO') completados += 1;
      else if (v.estado === 'CANCELADO') cancelados += 1;
      const prev = porCliente.get(v.cliente_id) ?? { total: 0, vuelos: 0 };
      prev.total += Number(v.monto_total_usd ?? 0);
      prev.vuelos += 1;
      porCliente.set(v.cliente_id, prev);
    }

    const topClientes = await this.buildTopClientes(porCliente);

    return {
      periodo: { desde: q.desde, hasta: q.hasta },
      resumen: {
        ingresos_cobrados_usd: round2(ingresosCobrados),
        ingresos_pendientes_usd: round2(ingresosPendientes),
        ingresos_pendientes_avion_usd: round2(ingresosPendientesAvion),
        otros_ingresos_vuelatour_usd: round2(otrosIngresosVuelatour),
        gastos_totales_usd: round2(gastos),
        saldo_disponible_usd: round2(saldo),
        vuelos_periodo: vuelosPeriodo.length,
        vuelos_completados: completados,
        vuelos_cancelados: cancelados,
        // ADITIVO (6-oct-2026): de `gastos_totales_usd`, las comisiones a
        // cargo de los aviones (invariante 50).
        comisiones_usd: round2(comisiones),
        // ADITIVO (13-oct-2026, API 0.0.75, invariante 67): Σ otros ingresos
        // de los aviones (ya dentro de `saldo_disponible_usd`).
        otros_ingresos_aviones_usd: round2(otrosIngresosAviones),
      },
      por_avion: porAvion,
      operacion: {
        solicitudes: pipeline.solicitud,
        cotizaciones: pipeline.cotizado,
        confirmados: pipeline.confirmado,
        en_vuelo: pipeline.en_vuelo,
        completados_periodo: completados,
        cancelados_periodo: cancelados,
      },
      top_clientes: topClientes,
    };
  }

  /**
   * Tablero operativo (Itzel/COORDINADOR): solicitudes del día, cotizaciones
   * pendientes, tasa de conversión (cotizado→confirmado) del periodo y vuelos
   * de la próxima semana. Doc 5.10.
   */
  async operativo(qPedido: OperativoQuery) {
    if (qPedido.desde > qPedido.hasta) {
      throw new BadRequestException('desde no puede ser posterior a hasta');
    }
    const q = await this.periodoOficial(qPedido);

    // Día actual en hora Cancún (regla del repo), no UTC: después de las
    // 19:00 el "hoy" UTC ya es mañana y el tablero mostraba 0 solicitudes.
    const diaCancun = (d: Date) =>
      new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Cancun' }).format(
        d,
      );
    const hoy = diaCancun(new Date());
    const hasta7 = diaCancun(new Date(Date.now() + 7 * 86_400_000));

    const [pipeline, vuelosPeriodo, solicitudesHoy, vuelosSemana] =
      await Promise.all([
        this.fetchEstadosAbiertos(),
        this.fetchVuelosOps(q.desde, q.hasta),
        this.fetchSolicitudesHoy(hoy),
        this.fetchVuelosSemana(hoy, hasta7),
      ]);

    // Pipeline en vivo (estado actual).
    let solicitudesAbiertas = 0;
    let cotizacionesPendientes = 0;
    let confirmados = 0;
    let enVuelo = 0;
    for (const e of pipeline) {
      if (e === 'SOLICITUD') solicitudesAbiertas += 1;
      else if (e === 'COTIZADO') cotizacionesPendientes += 1;
      else if (e === 'CONFIRMADO') confirmados += 1;
      else if (e === 'EN_VUELO') enVuelo += 1;
    }

    // Tasa de conversión del periodo: de los vuelos solicitados/cotizados en el
    // rango, qué proporción avanzó a confirmado o más (no se cuentan los que
    // siguen como solicitud o cotización abierta, ni los cancelados pre-confirmación).
    let cotizados = 0;
    let convertidos = 0;
    let cancelados = 0;
    for (const v of vuelosPeriodo) {
      // Avanzaron del estado COTIZADO (CONFIRMADO/EN_VUELO/COMPLETADO).
      const avanzado =
        v.estado === 'CONFIRMADO' ||
        v.estado === 'EN_VUELO' ||
        v.estado === 'COMPLETADO';
      if (v.estado === 'CANCELADO') cancelados += 1;
      // Base de conversión = todo lo que llegó al menos a cotización.
      if (v.estado !== 'SOLICITUD') cotizados += 1;
      if (avanzado) convertidos += 1;
    }
    const tasaConversion =
      cotizados > 0 ? round2((convertidos / cotizados) * 100) : 0;

    return {
      periodo: { desde: q.desde, hasta: q.hasta },
      hoy: {
        solicitudes_del_dia: solicitudesHoy,
        solicitudes_abiertas: solicitudesAbiertas,
        cotizaciones_pendientes: cotizacionesPendientes,
        confirmados,
        en_vuelo: enVuelo,
      },
      conversion: {
        base_cotizados: cotizados,
        convertidos,
        cancelados,
        tasa_conversion_pct: tasaConversion,
      },
      vuelos_semana: vuelosSemana,
      vuelos_semana_total: vuelosSemana.length,
    };
  }

  /**
   * Tablero de gastos (Jimmy/ANALISTA): gasto por avión y periodo, horas
   * voladas, costo/hora y utilidad/hora. Las horas se derivan de las escalas
   * (taco_llegada − taco_salida) de los vuelos COMPLETADOS del periodo. Doc 5.10.
   */
  async gastos(qPedido: GastosQuery) {
    if (qPedido.desde > qPedido.hasta) {
      throw new BadRequestException('desde no puede ser posterior a hasta');
    }
    const q = await this.periodoOficial(qPedido);

    const [aeronaves, gastos, vuelos] = await Promise.all([
      this.fetchAeronavesActivas(),
      this.fetchGastosPeriodo(q.desde, q.hasta),
      this.fetchVuelosHoras(q.desde, q.hasta),
    ]);

    // Horas voladas por avión EFECTIVO del tramo (herencia, 28-ago).
    const horasPorAvion = await this.horasPorAvion(
      vuelos.map((v) => ({ id: v.id, aeronave_id: v.aeronave_id ?? null })),
    );

    // Agrega ingresos cobrados y conteo por avión (las horas ya vienen por
    // tramo con herencia en horasPorAvion).
    const ingresosPorAvion = new Map<string, number>();
    const vuelosPorAvion = new Map<string, number>();
    for (const v of vuelos) {
      if (!v.aeronave_id) continue;
      vuelosPorAvion.set(
        v.aeronave_id,
        (vuelosPorAvion.get(v.aeronave_id) ?? 0) + 1,
      );
      if (v.cobrado) {
        ingresosPorAvion.set(
          v.aeronave_id,
          (ingresosPorAvion.get(v.aeronave_id) ?? 0) +
            Number(v.monto_total_usd ?? 0),
        );
      }
    }

    // Gasto en USD por avión (mismo criterio que el motor de reparto,
    // INCLUIDO el reparto manual gasto_reparto: los parciales mandan y el
    // remanente es gasto de la EMPRESA — entra al total, no a un avión).
    const repartosDash = await fetchRepartos(
      this.supabase.service,
      gastos.map((g) => g.id ?? '').filter(Boolean),
    );
    const { atribuciones, empresa } = expandirConReparto(gastos, repartosDash);
    const gastoPorAvion = new Map<string, number>();
    let sinTc = 0;
    let gastoSinAvion = 0;
    let gastoEmpresa = 0;
    // «Comisión del vendedor (avión)» (13-oct-2026, API 0.0.74, invariante
    // 61): renglón ADITIVO. Es costo del avión, pero por la columna
    // COMISIONES en el MES DEL VUELO (el reparto: `overview`), no por este
    // tablero, que va por fecha_gasto: queda DENTRO del total y FUERA de
    // gastos_avion_usd, del costo por hora, de la utilidad por avión y de
    // gastos_empresa_usd.
    let gastoComisionAvion = 0;
    // Un gasto repartido SIN TC debe contar UNA vez en el aviso (por padre,
    // no por parcial) — verificación 26-ago: antes contaba CERO veces y el
    // dinero desaparecía del tablero sin bandera.
    const padresSinTc = new Set<string>();
    for (const e of empresa) {
      const usd = this.toUsd({ ...e.gasto, monto: e.remanente });
      if (usd === null) {
        if (e.gasto.id) padresSinTc.add(e.gasto.id);
        continue;
      }
      gastoEmpresa += usd;
    }
    for (const g of atribuciones) {
      const usd = this.toUsd(g);
      if (usd === null) {
        if (!g.es_reparto_parcial) sinTc += 1;
        else if (g.id) padresSinTc.add(g.id);
        continue;
      }
      // LA CATEGORÍA DE EMPRESA MANDA SOBRE EL AVIÓN/VUELO (cliente,
      // 11-sep-2026 — fuente única `categoriaEsDeEmpresa`, la MISMA del
      // balance, del reparto a socios y del Libro Dinero): OTRO, NOMINA,
      // GASOLINA, FIJO y VISITA son gasto de VuelaTour aunque traigan avión
      // SELLADO, así que no entran a `gastos_usd`/`costo_hora_usd` de ningún
      // avión — van al bloque de EMPRESA (el dinero no se pierde, cambia de
      // renglón). Sin esto, el tablero pintaba un costo por hora que el
      // balance del mismo avión ya no reconocía. Los PARCIALES de un reparto
      // manual sí son del avión (el reparto gana). COMISION_VENDEDOR
      // (28-sep-2026, invariante 31; «(VuelaTour)» desde el 13-oct-2026): el
      // pago al vendedor que paga VuelaTour ⇒ también al bloque de EMPRESA
      // (`categoriaFueraDelAvion`). La «(avión)» va ANTES a su propio balde
      // (lado EXACTO: `ladoPagoVendedor`).
      if (!g.es_reparto_parcial && ladoPagoVendedor(g.categoria) === 'AVION') {
        gastoComisionAvion += usd;
        continue;
      }
      if (!g.es_reparto_parcial && categoriaFueraDelAvion(g.categoria)) {
        gastoEmpresa += usd;
        continue;
      }
      // Pago de AFAC (invariante 90): lo paga VuelaTour — EMPRESA, antes
      // que el gasto por avión (espejo de la hoja «permisos» del balance).
      if (esPagoAfac(g)) {
        gastoEmpresa += usd;
        continue;
      }
      if (!g.aeronave_id) {
        gastoSinAvion += usd;
        continue;
      }
      gastoPorAvion.set(
        g.aeronave_id,
        (gastoPorAvion.get(g.aeronave_id) ?? 0) + usd,
      );
    }

    sinTc += padresSinTc.size;
    const aviones = aeronaves.map((a) => {
      const gastoUsd = round2(gastoPorAvion.get(a.id) ?? 0);
      const horas = round2(horasPorAvion.get(a.id) ?? 0);
      const ingresos = round2(ingresosPorAvion.get(a.id) ?? 0);
      const utilidad = round2(ingresos - gastoUsd);
      return {
        aeronave_id: a.id,
        matricula: a.matricula,
        modelo: a.modelo,
        vuelos: vuelosPorAvion.get(a.id) ?? 0,
        horas_voladas: horas,
        gastos_usd: gastoUsd,
        ingresos_cobrado_usd: ingresos,
        utilidad_usd: utilidad,
        costo_hora_usd: horas > 0 ? round2(gastoUsd / horas) : null,
        utilidad_hora_usd: horas > 0 ? round2(utilidad / horas) : null,
      };
    });

    const totalGasto = aviones.reduce((acc, a) => acc + a.gastos_usd, 0);
    const totalHoras = aviones.reduce((acc, a) => acc + a.horas_voladas, 0);

    return {
      periodo: { desde: q.desde, hasta: q.hasta },
      resumen: {
        gastos_totales_usd: round2(
          totalGasto + gastoSinAvion + gastoEmpresa + gastoComisionAvion,
        ),
        gastos_avion_usd: round2(totalGasto),
        gastos_sin_avion_usd: round2(gastoSinAvion),
        // Gasto de la EMPRESA VuelaTour: remanentes de repartos manuales +
        // (11-sep-2026) TODA categoría de empresa sin reparto — OTRO,
        // NOMINA, GASOLINA, FIJO, VISITA — aunque traiga avión sellado.
        gastos_empresa_usd: round2(gastoEmpresa),
        // ADITIVA (13-oct-2026, API 0.0.74, invariante 61): pagos «Comisión
        // del vendedor (avión)» del periodo por fecha_gasto (ver arriba).
        gastos_comision_vendedor_avion_usd: round2(gastoComisionAvion),
        horas_voladas: round2(totalHoras),
        costo_hora_promedio_usd:
          totalHoras > 0 ? round2(totalGasto / totalHoras) : null,
        gastos_sin_tc: sinTc,
      },
      por_avion: aviones,
    };
  }

  /**
   * Dashboard de gastos por tarjeta corporativa (Ale/ADMIN): gasto en vivo por
   * tarjeta (terminación), por persona y por categoría dentro del periodo.
   * Doc 2.6 / 5.10. Considera gastos con medio_pago = TARJETA_CORP.
   */
  async tarjetas(qPedido: TarjetasQuery) {
    if (qPedido.desde > qPedido.hasta) {
      throw new BadRequestException('desde no puede ser posterior a hasta');
    }
    const q = await this.periodoOficial(qPedido);

    const gastos = await this.fetchGastosTarjeta(q.desde, q.hasta);

    const porTarjeta = new Map<string, { usd: number; movs: number }>();
    const porPersona = new Map<string, { usd: number; movs: number }>();
    const porCategoria = new Map<string, { usd: number; movs: number }>();
    let totalUsd = 0;
    let sinTc = 0;

    for (const g of gastos) {
      const usd = this.toUsd(g);
      if (usd === null) {
        sinTc += 1;
        continue;
      }
      totalUsd += usd;
      const term = g.tarjeta_terminacion ?? 'SIN_TARJETA';
      const t = porTarjeta.get(term) ?? { usd: 0, movs: 0 };
      t.usd += usd;
      t.movs += 1;
      porTarjeta.set(term, t);

      const persona = g.usuario_captura_id ?? 'SIN_USUARIO';
      const p = porPersona.get(persona) ?? { usd: 0, movs: 0 };
      p.usd += usd;
      p.movs += 1;
      porPersona.set(persona, p);

      const c = porCategoria.get(g.categoria) ?? { usd: 0, movs: 0 };
      c.usd += usd;
      c.movs += 1;
      porCategoria.set(g.categoria, c);
    }

    const [titulares, nombres] = await Promise.all([
      this.fetchTitularesTarjeta([...porTarjeta.keys()]),
      this.fetchNombresUsuarios([...porPersona.keys()]),
    ]);

    return {
      periodo: { desde: q.desde, hasta: q.hasta },
      resumen: {
        gasto_total_usd: round2(totalUsd),
        movimientos: gastos.length,
        tarjetas_con_gasto: porTarjeta.size,
        gastos_sin_tc: sinTc,
      },
      por_tarjeta: [...porTarjeta.entries()]
        .map(([term, v]) => ({
          terminacion: term,
          titular: titulares.get(term) ?? null,
          gasto_usd: round2(v.usd),
          movimientos: v.movs,
        }))
        .sort((a, b) => b.gasto_usd - a.gasto_usd),
      por_persona: [...porPersona.entries()]
        .map(([id, v]) => ({
          usuario_id: id === 'SIN_USUARIO' ? null : id,
          nombre: nombres.get(id) ?? 'Sin asignar',
          gasto_usd: round2(v.usd),
          movimientos: v.movs,
        }))
        .sort((a, b) => b.gasto_usd - a.gasto_usd),
      por_categoria: [...porCategoria.entries()]
        .map(([categoria, v]) => ({
          categoria,
          gasto_usd: round2(v.usd),
          movimientos: v.movs,
        }))
        .sort((a, b) => b.gasto_usd - a.gasto_usd),
    };
  }

  /**
   * Horas de piloto (COORDINADOR/ADMIN): horas voladas por piloto en el periodo
   * (suma de taco_llegada − taco_salida de escalas de vuelos COMPLETADOS), más
   * el acumulado del mes en curso para señalar el límite informativo de 90 hrs.
   * Doc 5.10 / 5.6. El límite NO bloquea, solo informa.
   */
  async horasPiloto(qPedido: HorasPilotoQuery) {
    if (qPedido.desde > qPedido.hasta) {
      throw new BadRequestException('desde no puede ser posterior a hasta');
    }
    const q = await this.periodoOficial(qPedido);

    // Mes en curso para el control del límite de 90 hrs — corte en hora
    // Cancún (regla del repo), no UTC: un vuelo del día 31 en la noche caía
    // en el mes equivocado.
    const hoyCancun = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Cancun',
    }).format(new Date());
    const mesDesde = `${hoyCancun.slice(0, 7)}-01`;
    const mesHasta = hoyCancun;

    const [vuelosPeriodo, vuelosMes] = await Promise.all([
      this.fetchVuelosCompletadosConPiloto(q.desde, q.hasta),
      this.fetchVuelosCompletadosConPiloto(mesDesde, mesHasta),
    ]);

    // Horas POR TRAMO: la ida y el regreso pueden volarlos pilotos distintos
    // (asignación por tramo) — atribuir todo el vuelo al piloto principal
    // inflaba al de la ida y desaparecía al del regreso.
    const [periodoPorPiloto, mesPorPiloto] = await Promise.all([
      this.horasPorPilotoTramo(vuelosPeriodo),
      this.horasPorPilotoTramo(vuelosMes),
    ]);

    const pilotoIds = [
      ...new Set([...periodoPorPiloto.keys(), ...mesPorPiloto.keys()]),
    ];
    const nombres = await this.fetchNombresUsuarios(pilotoIds);

    const pilotos = pilotoIds
      .map((id) => {
        const periodo = periodoPorPiloto.get(id) ?? {
          horas: 0,
          vuelos: new Set<string>(),
        };
        const horasMes = round2(mesPorPiloto.get(id)?.horas ?? 0);
        return {
          piloto_id: id,
          nombre: nombres.get(id) ?? 'Piloto',
          horas_periodo: round2(periodo.horas),
          vuelos_periodo: periodo.vuelos.size,
          horas_mes_actual: horasMes,
          limite_horas_mes: LIMITE_HORAS_MES,
          excede_limite: horasMes > LIMITE_HORAS_MES,
          horas_restantes_mes: round2(LIMITE_HORAS_MES - horasMes),
        };
      })
      .sort((a, b) => b.horas_periodo - a.horas_periodo);

    return {
      periodo: { desde: q.desde, hasta: q.hasta },
      mes_actual: { desde: mesDesde, hasta: mesHasta },
      limite_horas_mes: LIMITE_HORAS_MES,
      resumen: {
        horas_periodo_total: round2(
          pilotos.reduce((acc, p) => acc + p.horas_periodo, 0),
        ),
        pilotos_con_actividad: pilotos.filter((p) => p.horas_periodo > 0)
          .length,
        pilotos_sobre_limite: pilotos.filter((p) => p.excede_limite).length,
      },
      pilotos,
    };
  }

  // ============ helpers ============

  /** Convierte un gasto a USD. null = no se pudo (MXN sin tc_gasto). */
  private toUsd(g: {
    monto: string | number;
    moneda: string;
    tc_gasto: string | null;
  }): number | null {
    if (g.moneda === 'USD') return Number(g.monto);
    if (g.tc_gasto && Number(g.tc_gasto) > 0) {
      return Number(g.monto) / Number(g.tc_gasto);
    }
    return null;
  }

  /**
   * Horas voladas por vuelo: suma de (taco_llegada − taco_salida) de las escalas
   * con ambas lecturas. Devuelve un mapa vuelo_id → horas. Pagina los IDs para
   * no exceder el límite de la consulta `in`.
   */
  /**
   * Horas por AVIÓN EFECTIVO del tramo (28-ago): escala.aeronave_id ??
   * vuelo.aeronave_id, tramos cancelados fuera — antes todas las horas del
   * vuelo caían al avión del nivel vuelo y un vuelo mixto/combinado las
   * atribuía al avión equivocado (único lector de horas sin herencia).
   */
  private async horasPorAvion(
    vuelos: Array<{ id: string; aeronave_id: string | null }>,
  ): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (vuelos.length === 0) return out;
    const avionDelVuelo = new Map(vuelos.map((v) => [v.id, v.aeronave_id]));
    const vueloIds = vuelos.map((v) => v.id);
    const CHUNK = 200;
    for (let i = 0; i < vueloIds.length; i += CHUNK) {
      const slice = vueloIds.slice(i, i + CHUNK);
      const { data, error } = await this.supabase.service
        .from('escala')
        .select('vuelo_id, aeronave_id, taco_salida, taco_llegada')
        .in('vuelo_id', slice)
        .is('cancelada_at', null);
      if (error) throw new Error(error.message);
      for (const e of (data as EscalaTacoRow[] | null) ?? []) {
        const salida = e.taco_salida === null ? NaN : Number(e.taco_salida);
        const llegada = e.taco_llegada === null ? NaN : Number(e.taco_llegada);
        // Avión del tramo con herencia: el del tramo o el del vuelo.
        // (`a ?? b ?? null` ≡ `(a ?? null) ?? (b ?? null)`; la forma con
        // paréntesis la rechazaba prettier y la sin ellos tsc 5.9 —
        // `null ??` es "siempre nullish".)
        const avion =
          (e as { aeronave_id?: string | null }).aeronave_id ??
          avionDelVuelo.get(e.vuelo_id) ??
          null;
        if (
          avion &&
          Number.isFinite(salida) &&
          Number.isFinite(llegada) &&
          llegada > salida
        ) {
          out.set(avion, (out.get(avion) ?? 0) + (llegada - salida));
        }
      }
    }
    return out;
  }

  // ============ fetchers ============

  private async fetchEstadosAbiertos(): Promise<string[]> {
    let q = this.supabase.service
      .from('vuelo')
      .select('estado')
      .in('estado', ABIERTOS);
    // INICIO OFICIAL (invariante 86): abiertos sin fecha o desde el inicio.
    const inicio = await inicioOficialDe(this.configuracion);
    if (inicio) {
      q = q.or(`fecha_vuelo.is.null,fecha_vuelo.gte.${corteTs(inicio)}`);
    }
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    return (data ?? []).map((v) => v.estado as string);
  }

  private async fetchVuelosPeriodo(
    desde: string,
    hasta: string,
  ): Promise<VueloPeriodoRow[]> {
    // CIERRE DE MES (16-oct-2026, invariante 89): «ventas del periodo»
    // por el mes CONTABLE (cuadra con el reparto); sin la migración,
    // `fecha_vuelo` (0.0.87).
    const col = colPeriodoContable(
      await cierreMesDisponible(this.supabase.service),
    );
    const { data, error } = await this.supabase.service
      .from('vuelo')
      .select('estado, cliente_id, monto_total_usd')
      .gte(col, `${desde}T00:00:00-05:00`)
      .lte(col, `${hasta}T23:59:59-05:00`);
    if (error) throw new Error(error.message);
    return data ?? [];
  }

  private async fetchVuelosOps(
    desde: string,
    hasta: string,
  ): Promise<VueloOpsRow[]> {
    // Conversión: nos basamos en la fecha de solicitud (entrada al embudo).
    let q = this.supabase.service
      .from('vuelo')
      .select('id, estado, fecha_solicitud, fecha_vuelo')
      .gte('fecha_solicitud', `${desde}T00:00:00-05:00`)
      .lte('fecha_solicitud', `${hasta}T23:59:59-05:00`);
    // INICIO OFICIAL (invariante 86, auditoría 16-oct-2026, 0.0.85): un
    // vuelo solicitado en el periodo pero que VOLÓ antes del inicio (#234)
    // no aparece en el tablero; los sin fecha (cotizaciones) sí.
    const inicio = await inicioOficialDe(this.configuracion);
    if (inicio) {
      q = q.or(`fecha_vuelo.is.null,fecha_vuelo.gte.${corteTs(inicio)}`);
    }
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    return data ?? [];
  }

  private async fetchSolicitudesHoy(hoy: string): Promise<number> {
    const { count, error } = await this.supabase.service
      .from('vuelo')
      .select('id', { count: 'exact', head: true })
      .gte('fecha_solicitud', `${hoy}T00:00:00-05:00`)
      .lte('fecha_solicitud', `${hoy}T23:59:59-05:00`);
    if (error) throw new Error(error.message);
    return count ?? 0;
  }

  private async fetchVuelosSemana(
    hoy: string,
    hasta: string,
  ): Promise<
    Array<{
      id: string;
      folio: number | null;
      estado: string;
      origen_iata: string | null;
      destino_iata: string | null;
      fecha_vuelo: string | null;
      piloto_id: string | null;
      aeronave_id: string | null;
    }>
  > {
    const { data, error } = await this.supabase.service
      .from('vuelo')
      .select(
        'id, folio, estado, origen_iata, destino_iata, fecha_vuelo, piloto_id, aeronave_id',
      )
      .in('estado', ['CONFIRMADO', 'EN_VUELO'])
      // eje REAL a propósito (invariante 89): próximos vuelos (operativo)
      .gte('fecha_vuelo', `${hoy}T00:00:00-05:00`)
      .lte('fecha_vuelo', `${hasta}T23:59:59-05:00`)
      .order('fecha_vuelo', { ascending: true });
    if (error) throw new Error(error.message);
    return data ?? [];
  }

  private async fetchAeronavesActivas(): Promise<
    Array<{ id: string; matricula: string; modelo: string }>
  > {
    const { data, error } = await this.supabase.service
      .from('aeronave')
      .select('id, matricula, modelo')
      .eq('activa', true)
      .order('matricula', { ascending: true });
    if (error) throw new Error(error.message);
    return data ?? [];
  }

  private async fetchGastosPeriodo(
    desde: string,
    hasta: string,
  ): Promise<GastoRow[]> {
    const colAfac = colPagoAfac(
      await afacRealDisponible(this.supabase.service),
    );
    const { data, error } = await this.supabase.service
      .from('gasto')
      .select(
        `id, aeronave_id, usuario_captura_id, categoria, monto, moneda, tc_gasto, medio_pago, tarjeta_terminacion${colAfac}` as 'id, aeronave_id, usuario_captura_id, categoria, monto, moneda, tc_gasto, medio_pago, tarjeta_terminacion',
      )
      // Gastos PERSONALES del dueño fuera del tablero de gastos de la
      // empresa (26-ago); el tablero de TARJETAS sí los conserva — el cargo
      // en la tarjeta corporativa es real, sea de quien sea el gasto.
      .neq('categoria', 'PERSONAL_DUENO')
      // La tienda es otro negocio (invariante 153): fuera del tablero de
      // gastos de VuelaTour. El tablero de TARJETAS sí los conserva (el
      // cargo en la tarjeta es real).
      .neq(COLUMNA_UNIDAD_NEGOCIO, UNIDAD_TIENDA)
      .gte('fecha_gasto', desde)
      .lte('fecha_gasto', hasta);
    if (error) throw new Error(error.message);
    return data ?? [];
  }

  private async fetchGastosTarjeta(
    desde: string,
    hasta: string,
  ): Promise<GastoRow[]> {
    const { data, error } = await this.supabase.service
      .from('gasto')
      .select(
        'aeronave_id, usuario_captura_id, categoria, monto, moneda, tc_gasto, medio_pago, tarjeta_terminacion',
      )
      .eq('medio_pago', 'TARJETA_CORP')
      .gte('fecha_gasto', desde)
      .lte('fecha_gasto', hasta);
    if (error) throw new Error(error.message);
    return data ?? [];
  }

  private async fetchVuelosHoras(
    desde: string,
    hasta: string,
  ): Promise<VueloHorasRow[]> {
    // Solo vuelos COMPLETADOS aportan horas reales (tacómetro cerrado).
    const { data, error } = await this.supabase.service
      .from('vuelo')
      .select('id, aeronave_id, piloto_id, monto_total_usd, cobrado')
      .eq('estado', 'COMPLETADO')
      // eje REAL a propósito (invariante 89): horas voladas
      .gte('fecha_vuelo', `${desde}T00:00:00-05:00`)
      .lte('fecha_vuelo', `${hasta}T23:59:59-05:00`);
    if (error) throw new Error(error.message);
    return data ?? [];
  }

  private async fetchVuelosCompletadosConPiloto(
    desde: string,
    hasta: string,
  ): Promise<Array<{ id: string; piloto_id: string | null }>> {
    // Sin exigir piloto a nivel vuelo: el piloto puede vivir solo en el
    // tramo (ida/regreso con pilotos distintos) y esas horas también cuentan.
    const { data, error } = await this.supabase.service
      .from('vuelo')
      .select('id, piloto_id')
      .eq('estado', 'COMPLETADO')
      // eje REAL a propósito (invariante 89): horas por piloto
      .gte('fecha_vuelo', `${desde}T00:00:00-05:00`)
      .lte('fecha_vuelo', `${hasta}T23:59:59-05:00`);
    if (error) throw new Error(error.message);
    return data ?? [];
  }

  /**
   * Horas voladas por PILOTO a partir de los tacómetros de cada tramo
   * (taco_llegada − taco_salida), atribuidas al piloto del tramo o, si el
   * tramo no tiene, al piloto del vuelo — la MISMA regla que el perfil del
   * piloto en la app (users.horasDelMes) y el semáforo de asignación.
   */
  private async horasPorPilotoTramo(
    vuelos: Array<{ id: string; piloto_id: string | null }>,
  ): Promise<Map<string, { horas: number; vuelos: Set<string> }>> {
    const out = new Map<string, { horas: number; vuelos: Set<string> }>();
    if (vuelos.length === 0) return out;
    const pilotoPorVuelo = new Map(vuelos.map((v) => [v.id, v.piloto_id]));
    const ids = vuelos.map((v) => v.id);
    const CHUNK = 200;
    for (let i = 0; i < ids.length; i += CHUNK) {
      const slice = ids.slice(i, i + CHUNK);
      const { data, error } = await this.supabase.service
        .from('escala')
        .select('vuelo_id, piloto_id, taco_salida, taco_llegada')
        .in('vuelo_id', slice);
      if (error) throw new Error(error.message);
      for (const e of (data as Array<Record<string, unknown>> | null) ?? []) {
        const salida = e.taco_salida === null ? NaN : Number(e.taco_salida);
        const llegada = e.taco_llegada === null ? NaN : Number(e.taco_llegada);
        if (
          !Number.isFinite(salida) ||
          !Number.isFinite(llegada) ||
          llegada <= salida
        ) {
          continue;
        }
        const pid =
          (e.piloto_id as string | null) ??
          pilotoPorVuelo.get(e.vuelo_id as string) ??
          null;
        if (!pid) continue;
        const prev = out.get(pid) ?? { horas: 0, vuelos: new Set<string>() };
        prev.horas += llegada - salida;
        prev.vuelos.add(e.vuelo_id as string);
        out.set(pid, prev);
      }
    }
    return out;
  }

  private async fetchTitularesTarjeta(
    terminaciones: string[],
  ): Promise<Map<string, string>> {
    const clean = terminaciones.filter((t) => t && t !== 'SIN_TARJETA');
    if (clean.length === 0) return new Map();
    const { data, error } = await this.supabase.service
      .from('tarjeta_corporativa')
      .select('terminacion, nombre_titular')
      .in('terminacion', clean);
    if (error) throw new Error(error.message);
    return new Map(
      (data ?? []).map((t) => [
        t.terminacion as string,
        t.nombre_titular as string,
      ]),
    );
  }

  private async fetchNombresUsuarios(
    ids: string[],
  ): Promise<Map<string, string>> {
    const clean = ids.filter((id) => id && id !== 'SIN_USUARIO');
    if (clean.length === 0) return new Map();
    const { data, error } = await this.supabase.service
      .from('usuario')
      .select('id, nombre')
      .in('id', clean);
    if (error) throw new Error(error.message);
    return new Map(
      (data ?? []).map((u) => [u.id as string, u.nombre as string]),
    );
  }

  private async buildTopClientes(
    porCliente: Map<string, { total: number; vuelos: number }>,
  ) {
    const ids = [...porCliente.keys()];
    if (ids.length === 0) return [];
    const { data, error } = await this.supabase.service
      .from('cliente')
      .select('id, nombre')
      .in('id', ids);
    if (error) throw new Error(error.message);
    const nombres = new Map(
      (data ?? []).map((c) => [c.id as string, c.nombre as string]),
    );
    return [...porCliente.entries()]
      .map(([clienteId, v]) => ({
        cliente_id: clienteId,
        nombre: nombres.get(clienteId) ?? 'Cliente',
        vuelos: v.vuelos,
        ingresos_usd: round2(v.total),
      }))
      .sort((a, b) => b.ingresos_usd - a.ingresos_usd)
      .slice(0, 10);
  }
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
