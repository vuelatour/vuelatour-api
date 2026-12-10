import { Injectable, Logger, Optional } from '@nestjs/common';
import { corteTs, inicioOficialDe } from '../../common/inicio-oficial.util';
import { ConfiguracionService } from '../configuracion/configuracion.service';
import {
  efectivoQueCuentaEnCaja,
  saldoCaja,
} from '../../common/caja-chica-saldo.util';
import { porPagarDisponible } from '../../common/por-pagar-disponible.util';
import { CATEGORIAS_GASTO_SIN_AVION } from '../../common/categoria-gasto.util';
import {
  COLUMNA_UNIDAD_NEGOCIO,
  UNIDAD_TIENDA,
} from '../../common/unidad-negocio.util';
import { afacRealDisponible } from '../../common/afac-real-disponible.util';
import { clientRequestIdEvento } from '../../common/columna-opcional.util';
import { fetchRepartos } from '../../common/gasto-reparto.util';
import {
  colsTacoOmitido,
  tacoOmitidoDisponible,
} from '../../common/taco-omitido-disponible.util';
import { esTramoOmitido, faltanLlegadas } from '../../common/taco-omitido.util';
import {
  MANT_HITO_COLS,
  NOTA_SERVICIO_AUTOMATICO,
  hitoYaTieneOrden,
  type MantenimientoHitoRow,
} from '../../common/servicio-hito.util';
import {
  diagnosticoGrupo,
  normalizarExtrasGrupo,
  type HijoDiagnostico,
  type ProblemaGrupo,
} from '../groups/grupo-armador.util';
import {
  diagnosticoSobres,
  type SobreDiagnostico,
} from '../groups/particion-cobro.util';
import { Cron } from '@nestjs/schedule';
import {
  CRON_ALERTAS_CADA_HORA,
  CRON_RECORDATORIO_EVENTOS,
  CRON_RECORDATORIO_TACO,
  CRON_SERVICIO_HORAS,
} from '../../common/horarios-cron';
import { SupabaseService } from '../supabase/supabase.service';
import { AircraftService } from '../aircraft/aircraft.service';
import { AirportsService } from '../airports/airports.service';
import { CalendarSyncService } from '../calendar/calendar-sync.service';
import { EmailService } from '../notifications/email.service';
import {
  NotificationsService,
  type NotificationInput,
} from '../realtime/notifications.service';
import { Rol } from '../../common/types/auth.types';
import { ExpirationsService } from '../expirations/expirations.service';
import { EstadoVencimiento } from '../expirations/dto/expirations.dto';
import {
  avisoEventoBase,
  claveRecordatorio90,
  claveVispera,
  cuerpoEvento,
  diaSiguienteCancun,
  eventoFlotaCols,
  horaCancun,
  mapEventoRow,
  rangoDiaCancun,
  RECORDATORIO_EVENTO_MIN,
  ventanaRecordatorio90,
  type EventoFlotaRow,
  type EventoInterno,
} from '../calendar/evento-flota.util';

export interface AlertConfig {
  clave: string;
  descripcion: string;
  activa: boolean;
  canal: 'socket' | 'email' | 'ambos';
  roles: string[];
  dias_anticipacion: number[];
  horas_anticipacion: number | null;
}

/** Avión tal como lo mira el programa de servicio por horas. */
interface AvionServicio {
  id: string;
  matricula: string;
  servicio_intervalos: number[] | null;
  servicio_horas_base: number | string | null;
  activa?: boolean | null;
}

/** Etapa del programa cíclico (intervalo + nombre + tareas). */
interface EtapaServicio {
  intervalo_hr: number;
  nombre: string | null;
  tareas: string[];
}

function unwrap<T>(v: T | T[] | null | undefined): T | null {
  if (v == null) return null;
  return Array.isArray(v) ? (v[0] ?? null) : v;
}

function dateOnly(d: Date): string {
  return d.toISOString().slice(0, 10);
}

@Injectable()
export class AlertsService {
  private readonly logger = new Logger(AlertsService.name);

  constructor(
    private readonly supabase: SupabaseService,
    private readonly aircraft: AircraftService,
    private readonly airports: AirportsService,
    private readonly notifications: NotificationsService,
    private readonly email: EmailService,
    private readonly expirations: ExpirationsService,
    private readonly calendarSync: CalendarSyncService,
    // INICIO OFICIAL (16-oct-2026, invariante 86): piso de `vuelo_estancado`,
    // `cobro_pendiente` y `gastos_sin_avion`. Saldos (caja, inventario,
    // horas) sin piso. @Optional y ÚLTIMO (specs por posición).
    @Optional()
    private readonly configuracion?: ConfiguracionService,
  ) {}

  // ===== Cron =====

  // Horarios ESCALONADOS (27-nov-2026, invariante 148, `common/horarios-cron`):
  // ninguna tarea recurrente arranca en el mismo segundo que otra.
  @Cron(CRON_ALERTAS_CADA_HORA)
  async runHourly(): Promise<void> {
    await this.safe('permiso_pista', (c) => this.checkPermisoPista(c));
  }

  /**
   * Recordatorio al piloto de capturar el tacómetro de SALIDA antes del vuelo.
   * Corre cada minuto y avisa a 15, 10 y 5 min de la salida si aún no se ha
   * capturado. Cada umbral se envía una sola vez (dedupe vía notificacion).
   */
  @Cron(CRON_RECORDATORIO_TACO)
  async runTacoReminders(): Promise<void> {
    try {
      await this.checkTacoReminders();
    } catch (err) {
      this.logger.warn(
        `runTacoReminders falló: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private static readonly TACO_UMBRALES = [15, 10, 5] as const;

  private async checkTacoReminders(): Promise<void> {
    const now = Date.now();
    const desde = new Date(now).toISOString();
    const hasta = new Date(now + 16 * 60_000).toISOString();

    // Vuelos propios, operables, con piloto y salida en los próximos ~16 min.
    const { data: vuelos, error } = await this.supabase.service
      .from('vuelo')
      .select(
        'id, folio, piloto_id, origen_iata, destino_iata, fecha_vuelo, estado',
      )
      .eq('es_externo', false)
      .not('piloto_id', 'is', null)
      .not('fecha_vuelo', 'is', null)
      .in('estado', [
        'RESERVA',
        'SOLICITUD',
        'COTIZADO',
        'CONFIRMADO',
        'EN_VUELO',
      ])
      .gte('fecha_vuelo', desde)
      .lte('fecha_vuelo', hasta);
    if (error) throw new Error(error.message);
    if (!vuelos || vuelos.length === 0) return;

    for (const v of vuelos) {
      const salida = new Date(v.fecha_vuelo as string).getTime();
      const minutos = (salida - now) / 60_000;

      // El umbral que cae en esta ventana de 1 min (con tolerancia a desfase).
      const umbral = AlertsService.TACO_UMBRALES.find(
        (t) => minutos <= t && minutos > t - 1.5,
      );
      if (!umbral) continue;

      // ¿Ya se capturó el tacómetro de salida? PRIMER TRAMO ACTIVO (28-ago):
      // en un vuelo combinado el orden=1 es el ferry cancelado con salida
      // null para siempre — leerlo crudo repetía el recordatorio de más.
      const { data: primerTramo } = await this.supabase.service
        .from('escala')
        .select('taco_salida')
        .eq('vuelo_id', v.id as string)
        .is('cancelada_at', null)
        .order('orden', { ascending: true })
        .limit(1)
        .maybeSingle();
      if (primerTramo && primerTramo.taco_salida !== null) continue;

      // Dedupe: ¿ya se envió este umbral para este vuelo?
      const { count } = await this.supabase.service
        .from('notificacion')
        .select('id', { count: 'exact', head: true })
        .eq('tipo', 'recordatorio_taco')
        .eq('data->>vuelo_id', v.id as string)
        .eq('data->>umbral', String(umbral))
        // Los avisos por TRAMO llevan escala_id: sin esta exclusión, un
        // aviso de tramo emitido antes suprimía el recordatorio de capturar
        // la salida del tramo 1 (mismo vuelo_id+umbral).
        .is('data->>escala_id', null);
      if ((count ?? 0) > 0) continue;

      await this.notifications.notifyUser(v.piloto_id as string, {
        tipo: 'recordatorio_taco',
        titulo: `Captura el tacómetro · faltan ${umbral} min`,
        cuerpo: `Vuelo ${v.origen_iata as string} → ${v.destino_iata as string} (#${v.folio as number}). Sube la lectura de salida antes de despegar.`,
        data: { vuelo_id: v.id, folio: v.folio, umbral },
        link: `/flights/${v.id as string}`,
      });
      this.logger.log(
        `Recordatorio taco #${v.folio as number} · ${umbral} min → piloto ${v.piloto_id as string}`,
      );
    }

    // Tramos 2+ (redondos y viajes multi-día): cada tramo avisa en SU día
    // vía fecha_salida_plan — antes solo existía el aviso del tramo 1. La
    // salida de estos tramos la llena el sistema (propagación), así que el
    // aviso es operativo y pide capturar la LLEGADA al aterrizar, nunca
    // foto de salida (invariante "una foto por escala").
    // Tacómetro omitido (invariante 79): la columna solo con la migración.
    const colsOmitido = colsTacoOmitido(
      await tacoOmitidoDisponible(this.supabase.service),
    );
    const { data: tramos, error: errTramos } = await this.supabase.service
      .from('escala')
      .select(
        `id, orden, origen_iata, destino_iata, fecha_salida_plan, piloto_id, taco_llegada, vuelo:vuelo_id!inner(id, folio, piloto_id, fecha_vuelo, estado, es_externo)${colsOmitido}` as 'id, orden, origen_iata, destino_iata, fecha_salida_plan, piloto_id, taco_llegada, vuelo:vuelo_id!inner(id, folio, piloto_id, fecha_vuelo, estado, es_externo)',
      )
      .is('cancelada_at', null)
      .gt('orden', 1)
      .gte('fecha_salida_plan', desde)
      .lte('fecha_salida_plan', hasta)
      .eq('vuelo.es_externo', false)
      .in('vuelo.estado', [
        'RESERVA',
        'SOLICITUD',
        'COTIZADO',
        'CONFIRMADO',
        'EN_VUELO',
      ]);
    if (errTramos) throw new Error(errTramos.message);
    for (const t of tramos ?? []) {
      const vuelo = (Array.isArray(t.vuelo) ? t.vuelo[0] : t.vuelo) as Record<
        string,
        unknown
      > | null;
      if (!vuelo) continue;
      // Piloto del tramo con herencia del vuelo (asignación por tramo).
      const pilotoId =
        (t.piloto_id as string | null) ?? (vuelo.piloto_id as string | null);
      if (!pilotoId) continue;
      if (t.taco_llegada !== null) continue; // ese tramo ya voló
      // Tacómetro OMITIDO por la oficina (invariante 79): no se persigue.
      if (esTramoOmitido(t)) continue;
      // Fecha incoherente (tramo 2+ "antes" de la salida del vuelo, típico
      // dato viejo tras reagendar la ida): mejor callar que avisar mal.
      const salidaVuelo = vuelo.fecha_vuelo
        ? new Date(vuelo.fecha_vuelo as string).getTime()
        : null;
      const salidaTramo = new Date(t.fecha_salida_plan as string).getTime();
      if (salidaVuelo != null && salidaTramo <= salidaVuelo) continue;
      const minutosTramo = (salidaTramo - now) / 60_000;
      const umbral = AlertsService.TACO_UMBRALES.find(
        (u) => minutosTramo <= u && minutosTramo > u - 1.5,
      );
      if (!umbral) continue;
      const { count } = await this.supabase.service
        .from('notificacion')
        .select('id', { count: 'exact', head: true })
        .eq('tipo', 'recordatorio_taco')
        .eq('data->>escala_id', t.id as string)
        .eq('data->>umbral', String(umbral));
      if ((count ?? 0) > 0) continue;
      await this.notifications.notifyUser(pilotoId, {
        tipo: 'recordatorio_taco',
        titulo: `Tu tramo sale en ${umbral} min`,
        cuerpo: `${t.origen_iata as string} → ${t.destino_iata as string} (#${vuelo.folio as number}). Al aterrizar captura la llegada — la salida la llena el sistema.`,
        data: {
          vuelo_id: vuelo.id,
          escala_id: t.id,
          folio: vuelo.folio,
          umbral,
        },
        link: `/flights/${vuelo.id as string}`,
      });
      this.logger.log(
        `Recordatorio tramo ${t.origen_iata as string}→${t.destino_iata as string} #${vuelo.folio as number} · ${umbral} min → piloto ${pilotoId}`,
      );
    }
  }

  // ===== Recordatorios de eventos NO-vuelo (3-sep-2026) =====
  //
  // Incidente "Llenar Bitácora": el responsable recibió un solo aviso al
  // agendar (que además no le llegó) y nadie le recordó la cita. Dos
  // recordatorios directos (notifyUser, sin alerta_config) con dedupe en
  // alerta_emitida, patrón avisarTacoVencido: consultar ANTES, marcar
  // DESPUÉS de notifyUser === true, tolerar 23505. Multi-día: solo la fecha
  // de inicio. Selección de ventana en helpers puros (evento-flota.util).
  //
  // SOLO eventos CON responsable. Un evento sin responsable es PARA TODOS
  // (12-nov-2026, invariante 134): le aparece a cada quien en su calendario
  // (y la app le pone su recordatorio LOCAL), pero el servidor no le manda
  // recordatorio a toda la plantilla.

  private eventoRecordatoriosEnCurso = false;

  /** 90 min antes: eventos con responsable y fecha en [now+89, now+91]. La
   *  clave lleva la fecha al minuto: reagendar la hora vuelve a avisar. */
  @Cron(CRON_RECORDATORIO_EVENTOS)
  async runEventoRecordatorios(): Promise<void> {
    if (this.eventoRecordatoriosEnCurso) return;
    this.eventoRecordatoriosEnCurso = true;
    try {
      const { desde, hasta } = ventanaRecordatorio90(Date.now());
      const eventos = await this.eventosConResponsableEntre(desde, hasta);
      for (const ev of eventos) {
        await this.avisarRecordatorioEvento(
          ev,
          claveRecordatorio90(ev.id, ev.fecha),
          'evento_90m',
          `En ${RECORDATORIO_EVENTO_MIN} min · ${ev.titulo}`,
          cuerpoEvento(
            ev,
            `En ${RECORDATORIO_EVENTO_MIN} min · ${horaCancun(ev.fecha)}`,
          ),
        );
      }
    } catch (err) {
      this.logger.warn(
        `runEventoRecordatorios falló: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      this.eventoRecordatoriosEnCurso = false;
    }
  }

  /** Víspera (18:00 Cancún): eventos cuyo inicio cae en el día Cancún de
   *  MAÑANA. Clave por evento+día. */
  @Cron('0 18 * * *', { timeZone: 'America/Cancun' })
  async runEventosVispera(): Promise<void> {
    try {
      const dia = diaSiguienteCancun();
      const { desdeTs, hastaTs } = rangoDiaCancun(dia);
      const eventos = await this.eventosConResponsableEntre(desdeTs, hastaTs);
      for (const ev of eventos) {
        await this.avisarRecordatorioEvento(
          ev,
          claveVispera(ev.id, dia),
          'evento_vispera',
          `Mañana · ${ev.titulo}`,
          cuerpoEvento(ev, `Mañana ${horaCancun(ev.fecha)}`),
        );
      }
    } catch (err) {
      this.logger.warn(
        `runEventosVispera falló: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async eventosConResponsableEntre(
    desde: string,
    hasta: string,
  ): Promise<EventoInterno[]> {
    const { data, error } = await this.supabase.service
      .from('evento_flota')
      // Columna opcional hasta aplicar la migración 20260909000003.
      .select(
        eventoFlotaCols(
          await clientRequestIdEvento(this.supabase.service).disponible(),
        ),
      )
      .not('responsable_id', 'is', null)
      .gte('fecha', desde)
      .lte('fecha', hasta)
      .order('fecha', { ascending: true });
    if (error) throw new Error(error.message);
    return ((data ?? []) as unknown as EventoFlotaRow[]).map(mapEventoRow);
  }

  private async avisarRecordatorioEvento(
    ev: EventoInterno,
    dedupeKey: string,
    clave: string,
    titulo: string,
    cuerpo: string,
  ): Promise<void> {
    if (!ev.responsable_id) return;
    try {
      if (await this.yaEmitida(dedupeKey)) return;
      const ok = await this.notifications.notifyUser(ev.responsable_id, {
        tipo: 'recordatorio_evento',
        titulo,
        cuerpo,
        ...avisoEventoBase(ev),
      });
      if (!ok) return; // sin entrega (o externo): la clave queda libre
      // markIfNew tolera 23505 (otra corrida la marcó): mismo resultado.
      await this.markIfNew(dedupeKey, clave);
      this.logger.log(
        `Recordatorio evento "${ev.titulo}" (${clave}) → ${ev.responsable_id}`,
      );
    } catch (err) {
      // Un evento con problema (BD) no frena a los demás del mismo minuto.
      this.logger.warn(
        `Recordatorio evento ${ev.id} (${clave}) falló: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /** Candado en proceso: el cron de las 8:00 y el botón "Ejecutar ahora"
   *  entrelazados duplicaban efectos con escritura (p. ej. el mantenimiento
   *  auto-creado: dos SELECT "no existe" → dos INSERT). Una instancia de
   *  Railway ⇒ el mutex en memoria basta. */
  private barridoEnCurso = false;

  @Cron('0 8 * * *', { timeZone: 'America/Cancun' })
  async runDaily(): Promise<void> {
    if (this.barridoEnCurso) {
      this.logger.warn('runDaily saltado: ya hay un barrido en curso');
      return;
    }
    this.barridoEnCurso = true;
    try {
      await this.runDailyInner();
    } finally {
      this.barridoEnCurso = false;
    }
  }

  /** Candado del barrido de servicio (una corrida a la vez): el de 10 min
   *  puede tardar más que su periodo si la flota crece. */
  private servicioHorasEnCurso = false;

  /**
   * RED DE SEGURIDAD del programa de servicio (20-sep-2026, caso XA-VGV).
   *
   * Antes el programa se revisaba UNA vez al día (08:00 Cancún) y entre que
   * el avión cruzaba el umbral de 10 h y la orden aparecía podían pasar 24 h
   * — con varios vuelos al día eso se come casi todo el margen. El 19-sep el
   * cron corrió a las 08:00 con 2,238.8 h (faltaban 11.2), la oficina capturó
   * los tacos del vuelo #295 a las 08:40 (2,240.2 ⇒ faltan 9.8) y a las 08:49
   * Porfirio vio la leyenda SIN orden.
   *
   * El camino rápido es el HOOK de captura de tacómetro
   * (`revisarServicioDeAvion`, desde `flights.service`); esto es la malla que
   * recoge lo que ese hook no cubre (reasignar un tramo a otro avión, una
   * escritura por un camino nuevo, un hook que falló). MISMO cuerpo, mismos
   * candados: nunca duplica.
   */
  @Cron(CRON_SERVICIO_HORAS, { timeZone: 'America/Cancun' })
  async runServicioHoras(): Promise<void> {
    // El barrido diario ya incluye esta regla: correr las dos a la vez sería
    // pelear por el mismo insert (lo evita igual el candado por avión, pero
    // mejor no gastar las consultas).
    if (this.barridoEnCurso || this.servicioHorasEnCurso) return;
    this.servicioHorasEnCurso = true;
    try {
      await this.safe('servicio_horas', (c) => this.checkServicioPorHoras(c));
    } finally {
      this.servicioHorasEnCurso = false;
    }
  }

  private async runDailyInner(): Promise<void> {
    // Mantenimiento (no es alerta, no requiere alerta_config): espejo
    // vuelo↔ida antes de cualquier regla que lea el avión del vuelo.
    await this.sincronizarEspejoIda().catch((err: unknown) =>
      this.logger.error(
        `Espejo ida falló: ${err instanceof Error ? err.message : String(err)}`,
      ),
    );
    await this.anclarRefsComponentes().catch((err: unknown) =>
      this.logger.error(
        `Ancla de componentes falló: ${err instanceof Error ? err.message : String(err)}`,
      ),
    );
    await this.safe('vencimiento', (c) => this.checkVencimientos(c));
    // Directo (sin alerta_config): los documentos críticos YA VENCIDOS —
    // checkVencimientos solo mira futuros y el vencido quedaba mudo.
    await this.checkCriticosVencidos().catch((err: unknown) =>
      this.logger.error(
        `Críticos vencidos falló: ${err instanceof Error ? err.message : String(err)}`,
      ),
    );
    await this.safe('cobro_pendiente', (c) => this.checkCobrosPendientes(c));
    await this.safe('inventario_bajo', (c) => this.checkInventarioBajo(c));
    await this.safe('mantenimiento_programado', (c) =>
      this.checkMantenimientos(c),
    );
    await this.safe('servicio_horas', (c) => this.checkServicioPorHoras(c));
    await this.safe('caja_negativa', (c) => this.checkCajaNegativa(c));
    await this.safe('gastos_sin_avion', (c) => this.checkGastosSinAvion(c));
    await this.safe('combinacion_oportunidad', (c) =>
      this.checkCombinacionOportunidad(c),
    );
    await this.safe('vuelo_estancado', (c) => this.checkVuelosEstancados(c));
    await this.safe('grupo_desincronizado', (c) =>
      this.checkGrupoDesincronizado(c),
    );
  }

  /** Dispara todas las reglas activas de inmediato (para pruebas / botón admin). */
  async runAll(): Promise<{ ejecutadas: string[] }> {
    if (this.barridoEnCurso) {
      // Mismo candado que runDaily: mejor responder "en curso" que duplicar
      // inserciones del barrido entrelazado.
      return { ejecutadas: ['(saltado: ya hay un barrido en curso)'] };
    }
    this.barridoEnCurso = true;
    try {
      return await this.runAllInner();
    } finally {
      this.barridoEnCurso = false;
    }
  }

  private async runAllInner(): Promise<{ ejecutadas: string[] }> {
    const ejecutadas: string[] = [];
    try {
      await this.sincronizarEspejoIda();
      ejecutadas.push('espejo_ida');
    } catch (err) {
      this.logger.error(
        `Espejo ida falló: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    try {
      await this.anclarRefsComponentes();
      ejecutadas.push('ancla_componentes');
    } catch (err) {
      this.logger.error(
        `Ancla de componentes falló: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    for (const [clave, fn] of [
      ['permiso_pista', (c: AlertConfig) => this.checkPermisoPista(c)],
      ['vencimiento', (c: AlertConfig) => this.checkVencimientos(c)],
      ['cobro_pendiente', (c: AlertConfig) => this.checkCobrosPendientes(c)],
      ['inventario_bajo', (c: AlertConfig) => this.checkInventarioBajo(c)],
      [
        'mantenimiento_programado',
        (c: AlertConfig) => this.checkMantenimientos(c),
      ],
      ['servicio_horas', (c: AlertConfig) => this.checkServicioPorHoras(c)],
      ['caja_negativa', (c: AlertConfig) => this.checkCajaNegativa(c)],
      ['gastos_sin_avion', (c: AlertConfig) => this.checkGastosSinAvion(c)],
      ['vuelo_estancado', (c: AlertConfig) => this.checkVuelosEstancados(c)],
      [
        'grupo_desincronizado',
        (c: AlertConfig) => this.checkGrupoDesincronizado(c),
      ],
    ] as const) {
      const ran = await this.safe(clave, fn);
      if (ran) ejecutadas.push(clave);
    }
    return { ejecutadas };
  }

  private async safe(
    clave: string,
    fn: (c: AlertConfig) => Promise<void>,
  ): Promise<boolean> {
    try {
      const config = await this.getConfig(clave);
      if (!config || !config.activa) return false;
      await fn(config);
      return true;
    } catch (err) {
      this.logger.error(
        `Alerta ${clave} falló: ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
  }

  // ===== Reglas =====

  /**
   * Re-deriva el permiso de pista de los vuelos por venir antes de avisar.
   *
   * Dos casos que la derivación en la escritura no puede cubrir sola: un
   * aeropuerto que se marca `requiere_permiso` DESPUÉS de agendar el vuelo, y
   * los vuelos ya guardados antes de que existiera esta derivación (jul 2026:
   * 9 vuelos a HOL/PTU quedaron sin aviso). Barrido acotado a lo que aún se
   * va a volar; `refreshPermisosDeVuelo` solo escribe si algo cambió.
   */
  private async refrescarPermisosProximos(): Promise<void> {
    const hasta = new Date(Date.now() + 90 * 24 * 3600 * 1000);
    const { data, error } = await this.supabase.service
      .from('vuelo')
      .select('id')
      .neq('estado', 'CANCELADO')
      .not('fecha_vuelo', 'is', null)
      // fecha_fin: un viaje multi-día EN CURSO (día 1 ya pasado) también se
      // re-deriva — su regreso puede necesitar permiso marcado a mitad del
      // viaje.
      .gte('fecha_fin', new Date(Date.now() - 24 * 3600 * 1000).toISOString())
      .lte('fecha_vuelo', hasta.toISOString())
      .limit(500);
    if (error) throw new Error(error.message);
    for (const v of data ?? []) {
      // ESPEJO A GOOGLE (hueco H1, revisión adversaria 12-sep-2026): este
      // barrido escribe `estado_permiso` de vuelos y tramos hasta +90 días y
      // NO tenía hook. `estado_permiso` cambia el título («⚠ permiso
      // pendiente») y el color (ámbar) del evento, así que el calendario de la
      // oficina quedaba mintiendo: el cron corre a las 08:00 Cancún, ~16 h
      // DESPUÉS de la reconciliación de las 00:15, y a +90 d ni la ventana del
      // reconcile lo alcanzaba. Solo cuando REALMENTE escribió algo (el
      // método devuelve si tocó la BD) para no pedir 500 syncs por nada.
      // Con la cola activa el trigger ya encoló el cambio y esto solo adelanta
      // el drenado; sin cola es el único camino a Google.
      if (await this.airports.refreshPermisosDeVuelo(v.id as string)) {
        void this.calendarSync.syncFlight(v.id as string);
      }
    }
  }

  /**
   * Mantenimiento del espejo vuelo↔ida: `vuelo.aeronave_id` debe reflejar el
   * avión OPERATIVO del tramo 1 (asignación por tramo). Un bug de
   * quotes.revise (corregido ago 2026) regresaba el vuelo al avión de la
   * cotización al registrar un cobro/ajuste (vuelos #38/#59/#62/#64/#80) y la
   * tabla de Vuelos mostraba un avión que no fue el que voló. Este barrido
   * re-sincroniza cualquier divergencia; corre a diario y con el botón
   * "Ejecutar ahora" de Admin→Alertas.
   */

  /**
   * DETECTOR de combinaciones (28-ago, estrategia de pernocta): si un vuelo
   * deja el avión en P (su ÚLTIMO tramo activo es un ferry que sale de P) y
   * otro necesita salir de P (su PRIMER tramo activo es un ferry que llega
   * a P) entre 0 y 3 días después, se pueden combinar. Los ferries se
   * filtran por EVIDENCIA de vuelo (llegada real ≠ DEDUCIDO o fotos) — no
   * por taco_salida, que la propagación llena con DEDUCIDO justo en el caso
   * estrella (el anfitrión ya voló y su avión duerme en P). Solo AVISA
   * (dedupe por par): combinar es acción de oficina.
   */
  private async checkCombinacionOportunidad(config: AlertConfig) {
    const dia = (iso: string | null): string | null =>
      iso
        ? new Date(iso).toLocaleDateString('en-CA', {
            timeZone: 'America/Cancun',
          })
        : null;
    const hoy = dia(new Date().toISOString())!;
    const { data, error } = await this.supabase.service
      .from('escala')
      .select(
        'id, vuelo_id, orden, es_ferry, origen_iata, destino_iata, fecha_salida_plan, taco_llegada, taco_llegada_origen, foto_taco_salida_url, foto_taco_llegada_url, vuelo:vuelo!vuelo_id(id, folio, estado, es_externo, combinado_con_id, fecha_vuelo, aeronave:aeronave_id(matricula))',
      )
      .is('cancelada_at', null)
      .order('orden', { ascending: true })
      .limit(4000);
    if (error) throw new Error(error.message);

    interface Tramo {
      escalaId: string;
      orden: number;
      esFerry: boolean;
      origen: string;
      destino: string;
      fecha: string | null;
      sinEvidencia: boolean;
    }
    interface VueloAgg {
      vueloId: string;
      folio: number;
      estado: string;
      matricula: string | null;
      tramos: Tramo[];
    }
    const porVuelo = new Map<string, VueloAgg>();
    for (const e of data ?? []) {
      const raw = e.vuelo as unknown;
      const v = (Array.isArray(raw) ? raw[0] : raw) as Record<
        string,
        unknown
      > | null;
      if (!v || v.es_externo === true || v.combinado_con_id) continue;
      const rawA = (v.aeronave ?? null) as unknown;
      const av = (Array.isArray(rawA) ? rawA[0] : rawA) as {
        matricula?: string;
      } | null;
      let agg = porVuelo.get(v.id as string);
      if (!agg) {
        agg = {
          vueloId: v.id as string,
          folio: v.folio as number,
          estado: v.estado as string,
          matricula: av?.matricula ?? null,
          tramos: [],
        };
        porVuelo.set(v.id as string, agg);
      }
      agg.tramos.push({
        escalaId: e.id as string,
        orden: e.orden as number,
        esFerry: e.es_ferry === true,
        origen: (e.origen_iata as string).toUpperCase(),
        destino: (e.destino_iata as string).toUpperCase(),
        fecha: dia(
          (e.fecha_salida_plan as string | null) ??
            (v.fecha_vuelo as string | null),
        ),
        sinEvidencia:
          (e.taco_llegada == null || e.taco_llegada_origen === 'DEDUCIDO') &&
          !e.foto_taco_salida_url &&
          !e.foto_taco_llegada_url,
      });
    }

    interface Punta {
      vueloId: string;
      folio: number;
      matricula: string | null;
      aeropuerto: string;
      fecha: string;
    }
    const anfitriones: Punta[] = [];
    const cubiertos: Punta[] = [];
    const limite14 = 14 * 86_400_000;
    for (const agg of porVuelo.values()) {
      if (agg.tramos.length < 2) continue;
      const primero = agg.tramos[0];
      const ultimo = agg.tramos[agg.tramos.length - 1];
      // ANFITRIÓN: último tramo activo = ferry sin evidencia que sale de P.
      // EN_VUELO incluido (ya voló y su avión duerme en P: el caso estrella);
      // su ferry pudo planearse ayer — se admite hasta 3 días atrás.
      if (
        ['RESERVA', 'SOLICITUD', 'COTIZADO', 'CONFIRMADO', 'EN_VUELO'].includes(
          agg.estado,
        ) &&
        ultimo.esFerry &&
        ultimo.sinEvidencia &&
        ultimo.fecha &&
        Date.parse(hoy) - Date.parse(ultimo.fecha) <= 3 * 86_400_000 &&
        Date.parse(ultimo.fecha) - Date.parse(hoy) <= limite14
      ) {
        anfitriones.push({
          vueloId: agg.vueloId,
          folio: agg.folio,
          matricula: agg.matricula,
          aeropuerto: ultimo.origen,
          fecha: ultimo.fecha,
        });
      }
      // CUBIERTO: primer tramo activo = ferry sin evidencia que llega a P,
      // de HOY en adelante (el pasado no se combina).
      if (
        ['RESERVA', 'SOLICITUD', 'COTIZADO', 'CONFIRMADO'].includes(
          agg.estado,
        ) &&
        primero.esFerry &&
        primero.sinEvidencia &&
        primero.fecha &&
        primero.fecha >= hoy &&
        Date.parse(primero.fecha) - Date.parse(hoy) <= limite14
      ) {
        cubiertos.push({
          vueloId: agg.vueloId,
          folio: agg.folio,
          matricula: agg.matricula,
          aeropuerto: primero.destino,
          fecha: primero.fecha,
        });
      }
    }

    for (const anf of anfitriones) {
      for (const cub of cubiertos) {
        if (cub.vueloId === anf.vueloId) continue;
        if (cub.aeropuerto !== anf.aeropuerto) continue;
        const noches =
          (Date.parse(cub.fecha) - Date.parse(anf.fecha)) / 86_400_000;
        if (noches < 0 || noches > 3) continue;
        await this.dispatch(
          config,
          `combinacion_${anf.vueloId}_${cub.vueloId}`,
          {
            titulo: `Oportunidad: combinar #${anf.folio} y #${cub.folio}`,
            cuerpo: `El vuelo #${anf.folio} deja ${anf.matricula ?? 'su avión'} en ${anf.aeropuerto} el ${anf.fecha} y el #${cub.folio} necesita salir de ${anf.aeropuerto} el ${cub.fecha}. Combínalos desde el detalle del vuelo #${cub.folio}: el avión pernocta, se cancelan los dos ferries y el margen es de la empresa.`,
            tipo: 'alerta_sistema',
            link: `/admin/flights/${cub.vueloId}`,
          },
        );
      }
    }
  }

  private async sincronizarEspejoIda(): Promise<void> {
    // PRIMER TRAMO ACTIVO por vuelo (vuelos combinados, 28-ago): leer el
    // orden=1 a secas re-sincronizaba el vuelo con el avión de un ferry
    // CANCELADO y revertía a diario la reasignación al avión que sí vuela.
    const { data, error } = await this.supabase.service
      .from('escala')
      .select(
        'vuelo_id, orden, aeronave_id, vuelo!inner(folio, aeronave_id, es_externo)',
      )
      .is('cancelada_at', null)
      .order('orden', { ascending: true })
      .limit(4000);
    if (error) throw new Error(error.message);
    const vistos = new Set<string>();
    for (const e of data ?? []) {
      // Solo el PRIMER tramo activo de cada vuelo (vienen ordenados por
      // orden). OJO: se elige el primero ANTES de mirar su avión — filtrar
      // por avión primero haría que un tramo 1 heredado (null) cediera la
      // semilla al tramo 2 y el espejo pisara el vuelo con el avión de una
      // rotación.
      if (vistos.has(e.vuelo_id as string)) continue;
      vistos.add(e.vuelo_id as string);
      if (e.aeronave_id == null) continue;
      const raw = e.vuelo as unknown;
      const v = (Array.isArray(raw) ? raw[0] : raw) as {
        folio?: number;
        aeronave_id?: string | null;
        es_externo?: boolean;
      } | null;
      // Externos: el vuelo no lleva avión propio (referencia solo de tarifa).
      if (!v || v.es_externo) continue;
      if (v.aeronave_id === e.aeronave_id) continue;
      const { error: upErr } = await this.supabase.service
        .from('vuelo')
        .update({ aeronave_id: e.aeronave_id })
        .eq('id', e.vuelo_id as string);
      if (upErr) {
        this.logger.error(
          `Espejo ida: no se pudo re-sincronizar el vuelo #${v.folio}: ${upErr.message}`,
        );
        continue;
      }
      this.logger.warn(
        `Espejo ida: vuelo #${v.folio} re-sincronizado al avión del tramo 1.`,
      );
      // ESPEJO A GOOGLE (hueco H2, revisión adversaria 12-sep-2026): mover
      // `vuelo.aeronave_id` cambia la MATRÍCULA del título y el COLOR del
      // evento, y este barrido no tenía hook (corre en el cron de las 08:00
      // Cancún y en POST /alerts/run). Con la cola activa el trigger ya lo
      // encoló y esto solo adelanta el drenado.
      void this.calendarSync.syncFlight(e.vuelo_id as string);
    }
  }

  /**
   * Mantenimiento: ancla `aeronave_horas_ref` de motores/hélices que la tienen
   * NULL (creados antes de que existiera la referencia). Sin ancla, las horas
   * vivas NUNCA acumulan (el snapshot cae a la base capturada, casi siempre 0
   * — caso reportado 4 ago 2026: toda la flota en ceros). Se ancla al hobbs
   * ACTUAL: la base capturada se respeta y desde hoy acumula lo que vuele.
   *
   * El Hobbs sale de la FUENTE ÚNICA `hobbsDeAvion` → `currentHobbs`
   * (revisión adversaria 20-sep-2026). Antes esta regla armaba el máximo con
   * un `select … from escala` de TODA la flota SIN paginar —el mismo tope de
   * 1000 de PostgREST que se corrigió en el programa de servicio— y aquí el
   * número no solo se muestra: se ESCRIBE en `aeronave_horas_ref`, que es el
   * ancla de las horas vivas (invariante 1). Un ancla demasiado baja infla
   * las horas del componente para siempre. Además, con cero componentes por
   * anclar (lo normal) ya no se lee ninguna escala.
   */
  private async anclarRefsComponentes(): Promise<void> {
    // Memo por corrida: cada `currentHobbs` cuesta dos consultas paginadas y
    // un avión suele traer motor(es) + hélice(s) sin anclar a la vez.
    const hobbsCache = new Map<string, number>();
    for (const tabla of ['motor', 'helice'] as const) {
      const { data: comps, error } = await this.supabase.service
        .from(tabla)
        .select('id, aeronave_id, numero_serie')
        .is('aeronave_horas_ref', null)
        .not('aeronave_id', 'is', null);
      if (error) throw new Error(error.message);
      for (const c of comps ?? []) {
        const hobbs = await this.hobbsDeAvion(
          c.aeronave_id as string,
          hobbsCache,
        );
        const { error: upErr } = await this.supabase.service
          .from(tabla)
          .update({ aeronave_horas_ref: hobbs })
          .eq('id', c.id as string)
          .is('aeronave_horas_ref', null);
        if (upErr) {
          this.logger.error(
            `Ancla de ${tabla} ${c.numero_serie as string} falló: ${upErr.message}`,
          );
          continue;
        }
        this.logger.warn(
          `Ancla de ${tabla} ${c.numero_serie as string} fijada al hobbs ${hobbs}.`,
        );
      }
    }
  }

  /** Permiso de pista pendiente para un vuelo dentro de la ventana de anticipación. */
  private async checkPermisoPista(config: AlertConfig): Promise<void> {
    // Primero se pone al día el marcado; luego se avisa.
    await this.refrescarPermisosProximos();
    const horas = config.horas_anticipacion ?? 48;
    const limite = new Date(Date.now() + horas * 3600 * 1000);
    const { data, error } = await this.supabase.service
      .from('vuelo')
      .select('id, folio, origen_iata, destino_iata, fecha_vuelo')
      .eq('estado_permiso', 'pendiente')
      // RESERVA y SOLICITUD incluidas: los vuelos nacen en esos estados y
      // el permiso hay que tramitarlo ANTES de confirmar, no después.
      .in('estado', ['CONFIRMADO', 'COTIZADO', 'RESERVA', 'SOLICITUD'])
      .not('fecha_vuelo', 'is', null)
      .gte('fecha_vuelo', new Date().toISOString())
      .lte('fecha_vuelo', limite.toISOString());
    if (error) throw new Error(error.message);

    for (const v of data ?? []) {
      const fecha = v.fecha_vuelo
        ? new Date(v.fecha_vuelo).toLocaleString('es-MX', {
            dateStyle: 'short',
            timeStyle: 'short',
            timeZone: 'America/Cancun',
          })
        : 'por confirmar';
      await this.dispatch(config, `permiso_pista:${v.id}`, {
        tipo: 'permiso_pista',
        titulo: 'Permiso de pista por vencer',
        cuerpo: `${v.origen_iata} → ${v.destino_iata} · folio #${v.folio} · vuela ${fecha} y el permiso sigue pendiente`,
        data: { vuelo_id: v.id, folio: v.folio },
        link: `/admin/flights/${v.id}`,
      });
    }

    // Tramos 2+ con permiso propio pendiente: el permiso del regreso (o de
    // un tramo intermedio de un viaje multi-día) se evalúa contra SU
    // fecha_salida_plan — el query de arriba solo ve la fecha del día 1.
    const { data: tramos, error: errTramos } = await this.supabase.service
      .from('escala')
      .select(
        'id, origen_iata, destino_iata, fecha_salida_plan, vuelo:vuelo_id!inner(id, folio, estado)',
      )
      .eq('estado_permiso', 'pendiente')
      .gt('orden', 1)
      .is('cancelada_at', null)
      .not('fecha_salida_plan', 'is', null)
      .gte('fecha_salida_plan', new Date().toISOString())
      .lte('fecha_salida_plan', limite.toISOString())
      // EN_VUELO incluido: el tramo 4 de un viaje multi-día entra a su
      // ventana de 48h cuando el vuelo ya despegó el día 1. SOLICITUD igual
      // que en el barrido del vuelo.
      .in('vuelo.estado', [
        'CONFIRMADO',
        'COTIZADO',
        'RESERVA',
        'SOLICITUD',
        'EN_VUELO',
      ]);
    if (errTramos) throw new Error(errTramos.message);
    for (const t of tramos ?? []) {
      const vuelo = (Array.isArray(t.vuelo) ? t.vuelo[0] : t.vuelo) as Record<
        string,
        unknown
      > | null;
      if (!vuelo) continue;
      const fecha = new Date(t.fecha_salida_plan as string).toLocaleString(
        'es-MX',
        {
          dateStyle: 'short',
          timeStyle: 'short',
          timeZone: 'America/Cancun',
        },
      );
      await this.dispatch(config, `permiso_pista:tramo:${t.id as string}`, {
        tipo: 'permiso_pista',
        titulo: 'Permiso de pista por vencer (tramo)',
        cuerpo: `${t.origen_iata as string} → ${t.destino_iata as string} · folio #${vuelo.folio as number} · ese tramo vuela ${fecha} y su permiso sigue pendiente`,
        data: { vuelo_id: vuelo.id, escala_id: t.id, folio: vuelo.folio },
        link: `/admin/flights/${vuelo.id as string}`,
      });
    }
  }

  /** Documentos/licencias/permisos próximos a vencer, por cada umbral configurado. */
  private async checkVencimientos(config: AlertConfig): Promise<void> {
    const umbrales =
      config.dias_anticipacion.length > 0
        ? config.dias_anticipacion
        : [30, 15, 7];
    // Día Cancún (no UTC): a las 8am Cancún ambos coinciden, pero el criterio
    // de "hoy" del negocio es SIEMPRE hora Cancún.
    const hoyCancun = this.hoyCancun();
    for (const d of umbrales) {
      const target = dateOnly(new Date(Date.now() + d * 86400 * 1000));
      // VENTANA [hoy, target] y no fecha EXACTA: si el cron diario se pierde
      // un día (deploy, caída), la alerta de esa fecha jamás salía. El dedupe
      // por alerta_emitida (markIfNew) evita repetir las ya avisadas.
      const { data, error } = await this.supabase.service
        .from('vencimiento')
        .select(
          'id, fecha_vencimiento, referencia, tipo_documento(nombre), aeronave(matricula), piloto:usuario!piloto_id(nombre), motor(numero_serie, posicion, aeronave:aeronave_id(matricula))',
        )
        .is('deleted_at', null)
        .gte('fecha_vencimiento', hoyCancun)
        .lte('fecha_vencimiento', target);
      if (error) throw new Error(error.message);

      for (const row of data ?? []) {
        const tipo =
          unwrap(
            row.tipo_documento as unknown as
              | { nombre: string }
              | { nombre: string }[]
              | null,
          )?.nombre ?? 'Documento';
        const aeronave = unwrap(
          row.aeronave as unknown as
            | { matricula: string }
            | { matricula: string }[]
            | null,
        )?.matricula;
        const piloto = unwrap(
          row.piloto as unknown as
            | { nombre: string }
            | { nombre: string }[]
            | null,
        )?.nombre;
        // Vencimiento de MOTOR (p. ej. TBO calendario): nombra motor y avión.
        const motor = unwrap(
          row.motor as unknown as
            | {
                numero_serie: string;
                posicion: string;
                aeronave?:
                  | { matricula: string }
                  | { matricula: string }[]
                  | null;
              }
            | {
                numero_serie: string;
                posicion: string;
                aeronave?:
                  | { matricula: string }
                  | { matricula: string }[]
                  | null;
              }[]
            | null,
        );
        const motorNombre = motor
          ? `motor ${motor.numero_serie}${unwrap(motor.aeronave ?? null)?.matricula ? ` de ${unwrap(motor.aeronave ?? null)!.matricula}` : ''}`
          : null;
        const entidad =
          aeronave ?? piloto ?? motorNombre ?? row.referencia ?? '';
        await this.dispatch(config, `venc:${row.id}:${d}`, {
          tipo: 'vencimiento',
          titulo: `Vence en ${d} días: ${tipo}`,
          cuerpo: `${tipo}${entidad ? ` de ${entidad}` : ''} vence el ${row.fecha_vencimiento}`,
          data: { vencimiento_id: row.id, dias: d },
        });
      }
    }
  }

  /** Mantenimientos programados próximos (por cada umbral configurado). */
  private async checkMantenimientos(config: AlertConfig): Promise<void> {
    const umbrales =
      config.dias_anticipacion.length > 0
        ? config.dias_anticipacion
        : [15, 7, 1];
    const hoyCancun = this.hoyCancun();
    for (const d of umbrales) {
      const target = dateOnly(new Date(Date.now() + d * 86400 * 1000));
      // VENTANA [hoy, target] en vez de fecha exacta: un cron perdido ya no
      // silencia la alerta para siempre (markIfNew deduplica las ya avisadas).
      const { data, error } = await this.supabase.service
        .from('mantenimiento')
        .select(
          'id, descripcion, fecha_programada, aeronave_id, aeronave(matricula)',
        )
        .eq('tipo', 'PROGRAMADO')
        .is('fecha_realizada', null)
        .gte('fecha_programada', hoyCancun)
        .lte('fecha_programada', target);
      if (error) throw new Error(error.message);

      for (const m of data ?? []) {
        const matricula =
          unwrap(
            m.aeronave as unknown as
              | { matricula: string }
              | { matricula: string }[]
              | null,
          )?.matricula ?? 'aeronave';
        await this.dispatch(config, `mant:${m.id}:${d}`, {
          tipo: 'mantenimiento_programado',
          titulo: `Mantenimiento en ${d} día(s): ${matricula}`,
          cuerpo: `${m.descripcion} (programado ${m.fecha_programada})`,
          data: { mantenimiento_id: m.id, aeronave_id: m.aeronave_id, dias: d },
          link: `/admin/aircraft/${m.aeronave_id}`,
        });
      }
    }
  }

  /** Vuelos completados sin cobrar tras X días. */
  private async checkCobrosPendientes(config: AlertConfig): Promise<void> {
    const umbrales =
      config.dias_anticipacion.length > 0 ? config.dias_anticipacion : [3];
    // INICIO OFICIAL (invariante 86): por `fecha_vuelo`, no por
    // `updated_at`: un vuelo anterior editado hoy no vuelve a avisar.
    const inicio = await inicioOficialDe(this.configuracion);
    for (const d of umbrales) {
      const corte = new Date(Date.now() - d * 86400 * 1000).toISOString();
      let qv = this.supabase.service
        .from('vuelo')
        .select(
          'id, folio, origen_iata, destino_iata, monto_total_usd, updated_at',
        );
      if (inicio) qv = qv.gte('fecha_vuelo', corteTs(inicio));
      const { data, error } = await qv
        .eq('estado', 'COMPLETADO')
        .eq('cobrado', false)
        // Sin precio no hay cuenta por cobrar: los vuelos de Servicio y
        // reservas a $0 generaban regaños de "$0 USD" cada 3 días. Trade-off
        // consciente: un vuelo de cliente real completado SIN cotizar también
        // calla aquí — lo vigilan el pre-cierre y el balance (en prod hay 26
        // vuelos a $0 de clientes no internos; filtrar por es_interno
        // soltaría esa avalancha de regaños de golpe).
        .gt('monto_total_usd', 0)
        .lte('updated_at', corte);
      if (error) throw new Error(error.message);

      for (const v of data ?? []) {
        await this.dispatch(config, `cobro:${v.id}:${d}`, {
          tipo: 'cobro_pendiente',
          titulo: 'Cobro pendiente',
          cuerpo: `Vuelo #${v.folio} (${v.origen_iata} → ${v.destino_iata}) completado sin cobrar · $${Number(v.monto_total_usd).toLocaleString('en-US')} USD`,
          data: { vuelo_id: v.id, folio: v.folio },
          link: `/admin/flights/${v.id}`,
        });
      }
    }
  }

  /** Ítems de inventario por debajo del stock mínimo (stock calculado del cardex). */
  private async checkInventarioBajo(config: AlertConfig): Promise<void> {
    const { data: items, error: itemsErr } = await this.supabase.service
      .from('inventario_item')
      .select('id, nombre, stock_minimo')
      .eq('activo', true);
    if (itemsErr) throw new Error(itemsErr.message);
    if (!items || items.length === 0) return;

    const { data: movs, error: movsErr } = await this.supabase.service
      .from('inventario_movimiento')
      .select('item_id, tipo, cantidad');
    if (movsErr) throw new Error(movsErr.message);

    const stock = new Map<string, number>();
    for (const m of movs ?? []) {
      const cant = Number(m.cantidad);
      // ENTRADA/DEVOLUCION/AJUSTE suman; SALIDA resta; un TRASPASO entre
      // ubicaciones (invariante 111) no mueve la existencia total.
      if (m.tipo === 'TRASPASO') continue;
      const signo = m.tipo === 'SALIDA' ? -cant : cant;
      stock.set(
        m.item_id as string,
        (stock.get(m.item_id as string) ?? 0) + signo,
      );
    }

    const mes = dateOnly(new Date()).slice(0, 7); // YYYY-MM: re-alerta a lo sumo 1 vez al mes por ítem
    for (const it of items) {
      const actual = stock.get(it.id as string) ?? 0;
      const minimo = Number(it.stock_minimo);
      if (minimo > 0 && actual < minimo) {
        await this.dispatch(config, `inv:${it.id}:${mes}`, {
          tipo: 'inventario_bajo',
          titulo: 'Inventario bajo',
          cuerpo: `${it.nombre}: ${actual} en stock (mínimo ${minimo})`,
          data: { item_id: it.id, stock: actual, minimo },
        });
      }
    }
  }

  /**
   * Servicio POR HORAS y TBO de componentes: nadie debería tener que abrir el
   * expediente del avión para enterarse. Avisa cuando faltan pocas horas para
   * el próximo servicio del programa cíclico o para agotar el TBO de un
   * motor/hélice (re-alerta a lo sumo una vez al mes por objetivo).
   */
  /**
   * Candado EN MEMORIA por AVIÓN del programa de servicio. El hook de captura
   * de tacómetro y los crones (08:00 y cada 10 min) pueden coincidir en el
   * mismo avión: sin esto, dos «no existe» simultáneos = dos órdenes para el
   * mismo hito. Railway corre UNA réplica, así que el mutex en memoria basta
   * (mismo razonamiento que `barridoEnCurso`).
   */
  private readonly servicioEnCursoPorAvion = new Set<string>();

  /**
   * Aviones a los que les llegó OTRA escritura de tacómetro MIENTRAS su
   * revisión ya estaba corriendo (revisión adversaria 20-sep-2026).
   *
   * Sin esto, esa segunda lectura se descartaba en silencio: la corrida en
   * curso pudo leer el Hobbs ANTES de que la escritura nueva se guardara, así
   * que la que cruzaba el umbral no la veía NADIE y la orden se quedaba
   * esperando al cron de 10 min. No es teórico: es EXACTAMENTE la forma del
   * caso XA-VGV (la oficina capturó los tres tramos del vuelo #295 entre las
   * 08:40 y las 08:42) y el outbox de la app sube sus capturas en ráfaga.
   */
  private readonly servicioPendientePorAvion = new Set<string>();

  /** Tope de re-pasadas por llamada: con una ráfaga larga el cron de 10 min
   *  es la red, no hace falta perseguir cada lectura en el mismo tick. */
  private static readonly MAX_PASADAS_SERVICIO = 3;

  /**
   * REVISIÓN INMEDIATA del programa de servicio de UN avión (20-sep-2026).
   *
   * La llama `flights.service` después de CADA escritura de tacómetro que
   * puede subir el Hobbs (captura del piloto, confirmación/ajuste de oficina,
   * restaurar un tramo). Así la orden queda creada EN EL MOMENTO en que el
   * avión entra a las 10 h del hito, no a las 08:00 del día siguiente.
   *
   * Es EXACTAMENTE el mismo cuerpo que corre el barrido de flota (mismo
   * dedupe por existencia, mismo texto de notas, mismo dispatch con dedupe
   * mensual, mismo espejo a Google): nunca puede crear una orden que el
   * barrido no habría creado, ni duplicar la que ya existe.
   *
   * BEST-EFFORT ABSOLUTO: NUNCA lanza. Es un efecto secundario de guardar un
   * tacómetro — si falla, la lectura del piloto ya quedó guardada y el cron
   * de 10 min lo recoge.
   */
  async revisarServicioDeAvion(aeronaveId: string): Promise<void> {
    try {
      if (!aeronaveId) return;
      // El barrido ya va a mirar toda la flota en esta misma corrida: dejarlo
      // trabajar (y si este avión se le escapó, el cron de 10 min lo agarra).
      if (this.barridoEnCurso) return;
      if (this.servicioEnCursoPorAvion.has(aeronaveId)) {
        // NO se tira la lectura: la corrida en curso pudo leer el Hobbs ANTES
        // de esta escritura. Se anota y la corrida en curso la recoge al
        // terminar (ver `servicioPendientePorAvion`).
        this.servicioPendientePorAvion.add(aeronaveId);
        return;
      }
      let pasadas = 0;
      do {
        // Nuestra pasada va a leer el Hobbs VIGENTE: lo anotado hasta aquí
        // queda cubierto por ella.
        this.servicioPendientePorAvion.delete(aeronaveId);
        await this.revisarServicioDeAvionUnaVez(aeronaveId);
        pasadas += 1;
      } while (
        this.servicioPendientePorAvion.has(aeronaveId) &&
        pasadas < AlertsService.MAX_PASADAS_SERVICIO
      );
    } catch (err) {
      this.logger.warn(
        `revisarServicioDeAvion(${aeronaveId}) falló: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /** UNA pasada del programa de servicio de un avión (la comparte el bucle
   *  anti-carrera de `revisarServicioDeAvion`). */
  private async revisarServicioDeAvionUnaVez(
    aeronaveId: string,
  ): Promise<void> {
    const config = await this.getConfig('servicio_horas');
    if (!config || !config.activa) return;
    const { data: avion, error } = await this.supabase.service
      .from('aeronave')
      .select('id, matricula, activa, servicio_intervalos, servicio_horas_base')
      .eq('id', aeronaveId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    // Avión dado de baja: fuera del programa, igual que en el barrido
    // (`.eq('activa', true)`).
    if (!avion || avion.activa === false) return;
    const etapas = await this.aircraft.etapasDeServicio(aeronaveId);
    await this.revisarProgramaDeServicio(
      config,
      avion,
      etapas,
      dateOnly(new Date()).slice(0, 7),
      config.horas_anticipacion ?? 10,
      new Map(),
    );
  }

  /**
   * Hobbs (horas actuales) de un avión con la FUENTE ÚNICA del panel:
   * `AircraftService.currentHobbs` — el MISMO número que la tarjeta «Horas
   * actuales (Hobbs)» y que alimenta «faltan N h».
   *
   * Antes esta regla armaba el Hobbs con un `select … from escala` de toda la
   * flota SIN paginar: PostgREST corta en 1000 filas EN SILENCIO y, pasado
   * ese tope, el máximo podía salir viejo y el servicio no dispararse nunca
   * (misma familia que el anti-cap-1000 de `aircraft.aptitudBulk`).
   * `currentHobbs` va paginado, respeta la herencia del avión del vuelo
   * cuando el tramo no trae `aeronave_id` y deja fuera vuelos y tramos
   * cancelados.
   */
  private async hobbsDeAvion(
    aeronaveId: string,
    cache: Map<string, number>,
  ): Promise<number> {
    const memo = cache.get(aeronaveId);
    if (memo != null) return memo;
    const hobbs = await this.aircraft.currentHobbs(aeronaveId);
    cache.set(aeronaveId, hobbs);
    return hobbs;
  }

  /**
   * CUERPO ÚNICO del programa de servicio por horas de UN avión: lo comparten
   * el barrido de flota (crones de 08:00 y de 10 min) y el hook de captura de
   * tacómetro. Deja creada la orden PROGRAMADA sin fecha y avisa.
   *
   * El sistema DEJA CREADO el mantenimiento (PROGRAMADO, sin fecha): el
   * mecánico solo confirma cuándo entra al taller (app/panel) y con fecha
   * aparece en el calendario y en los recordatorios por fecha. Idempotente
   * por EXISTENCIA (no por `alerta_emitida`) con el criterio canónico de
   * `servicio-hito.util` — el MISMO que decide `proximo_servicio.orden` en la
   * ficha del avión.
   */
  private async revisarProgramaDeServicio(
    config: AlertConfig,
    avion: AvionServicio,
    etapas: EtapaServicio[],
    mes: string,
    umbralHoras: number,
    hobbsCache: Map<string, number>,
  ): Promise<void> {
    const aeronaveId = avion.id;
    // Otro camino (cron o hook) ya está revisando este avión: su insert es el
    // mismo que haría este. Duplicar sería el único error imperdonable aquí.
    if (this.servicioEnCursoPorAvion.has(aeronaveId)) return;
    this.servicioEnCursoPorAvion.add(aeronaveId);
    try {
      const hobbs = await this.hobbsDeAvion(aeronaveId, hobbsCache);
      if (hobbs <= 0) return;
      // Las órdenes se leen ANTES de calcular el hito (invariante 108,
      // 27-oct-2026): una orden ABIERTA ya alcanzada sostiene el próximo
      // servicio con `faltan` negativo, y el programa automático NO crea la
      // del siguiente hito mientras esa siga sin marcarse COMPLETADO. Es la
      // misma lectura que usa el dedupe de abajo (ficha, listado y programa
      // deciden con los mismos datos).
      const { data: mantsHito, error: mhErr } = await this.supabase.service
        .from('mantenimiento')
        .select(MANT_HITO_COLS)
        .eq('aeronave_id', aeronaveId);
      if (mhErr) throw new Error(mhErr.message);
      const mants = (mantsHito ?? []) as unknown as MantenimientoHitoRow[];
      const prox = this.aircraft.proximoServicioDetallado(
        avion.servicio_intervalos ?? [],
        Number(avion.servicio_horas_base ?? 0),
        hobbs,
        etapas,
        mants,
      );
      if (!prox || prox.faltan > umbralHoras) return;
      // Vencido = el hito ya quedó atrás y ningún servicio hecho lo atiende.
      // Desde el 18-nov-2026 (invariante 138) el hito se sostiene TAMBIÉN sin
      // orden (`hitoAnclado`): si nunca nació —N4142R, hito de 4,500— se crea
      // aquí mismo, ya vencida, y el aviso lo dice.
      const vencido = prox.faltan < 0;
      const vencidoHr = Number(Math.abs(prox.faltan).toFixed(1));
      const yaExiste = hitoYaTieneOrden(mants, prox);

      let mantenimientoId: string | null = null;
      if (!yaExiste) {
        const nombreServicio = prox.nombre ?? `Servicio de ${prox.intervalo} h`;
        const { data: creado, error: crErr } = await this.supabase.service
          .from('mantenimiento')
          .insert({
            aeronave_id: aeronaveId,
            estado: 'PROGRAMADO',
            tipo: 'PROGRAMADO',
            descripcion: nombreServicio,
            horas_programadas: prox.a_las,
            etapa_intervalo_hr: prox.intervalo,
            notas: vencido
              ? `${NOTA_SERVICIO_AUTOMATICO} por el programa de servicio: el hito de ${prox.a_las} h ya se alcanzó (vencido por ${vencidoHr} h, tacómetro ${hobbs}). Confirma la fecha de entrada al taller.`
              : `${NOTA_SERVICIO_AUTOMATICO} por el programa de servicio: faltan ${prox.faltan} h para el hito de ${prox.a_las} h (tacómetro ${hobbs}). Confirma la fecha de entrada al taller.`,
          })
          .select('id')
          .single();
        if (crErr) {
          // No tirar el barrido de toda la flota por un insert: la alerta
          // sale igual y el siguiente run reintenta la creación.
          this.logger.warn(
            `No se pudo crear el mantenimiento automático de ${avion.matricula}: ${crErr.message}`,
          );
        } else {
          mantenimientoId = creado.id as string;
          // Espejo a Google Calendar (C1, 12-sep-2026): este mantenimiento
          // nace SIN fecha, así que hoy no agenda nada — el hook está por
          // contrato (todo camino de escritura de `mantenimiento` lo llama)
          // y para que el día que el cron nazca con fecha, el calendario de
          // la oficina lo tenga sin tocar nada más. Best-effort.
          void this.calendarSync
            .syncMantenimiento(mantenimientoId)
            .catch(() => undefined);
        }
      }
      const tareasTxt =
        prox.tareas.length > 0
          ? ` Incluye: ${prox.tareas.slice(0, 4).join(', ')}${
              prox.tareas.length > 4 ? '…' : ''
            }.`
          : '';
      // El cierre del aviso VENCIDO no puede mentir sobre la orden: «sigue
      // abierta» solo es cierto si ya existía. Si se acaba de crear en esta
      // misma pasada (el hito se venció sin orden) hay que confirmarle fecha;
      // y si el insert falló, no se promete una orden que no está.
      const ordenVencidaTxt = yaExiste
        ? 'Su orden sigue abierta: al terminar el servicio márcala como COMPLETADA para que el programa pase al siguiente hito.'
        : mantenimientoId
          ? 'Su orden quedó PROGRAMADA sin fecha: confirma la entrada al taller y, al terminar el servicio, márcala como COMPLETADA para que el programa pase al siguiente hito.'
          : 'Su orden no se pudo crear en este intento (el sistema lo reintenta solo); el programa no pasa al siguiente hito hasta que ese servicio quede COMPLETADO.';
      await this.dispatch(
        config,
        `servicio:${aeronaveId}:${prox.a_las}:${mes}`,
        {
          tipo: 'mantenimiento_programado',
          titulo: vencido
            ? `Servicio por horas VENCIDO: ${avion.matricula}`
            : `Servicio por horas cerca: ${avion.matricula}`,
          cuerpo: vencido
            ? `El servicio de ${prox.intervalo} hrs (a las ${prox.a_las}) está vencido por ${vencidoHr} hrs. Tacómetro actual: ${hobbs}.${tareasTxt} ${ordenVencidaTxt}`
            : `Faltan ${prox.faltan} hrs para el servicio de ${prox.intervalo} hrs (a las ${prox.a_las}). Tacómetro actual: ${hobbs}.${tareasTxt} El mantenimiento ya quedó PROGRAMADO: confirma la fecha de entrada al taller.`,
          data: {
            aeronave_id: aeronaveId,
            a_las: prox.a_las,
            ...(mantenimientoId ? { mantenimiento_id: mantenimientoId } : {}),
          },
          link: `/admin/aircraft/${aeronaveId}`,
        },
      );
    } finally {
      this.servicioEnCursoPorAvion.delete(aeronaveId);
    }
  }

  private async checkServicioPorHoras(config: AlertConfig): Promise<void> {
    const umbralHoras = config.horas_anticipacion ?? 10;
    const mes = dateOnly(new Date()).slice(0, 7);
    // Memo del Hobbs por avión DE ESTA CORRIDA (el cálculo va paginado y
    // cuesta dos consultas por avión): la usan el programa de servicio y el
    // TBO de componentes.
    const hobbsPorAvion = new Map<string, number>();

    const { data: aviones, error } = await this.supabase.service
      .from('aeronave')
      .select('id, matricula, servicio_intervalos, servicio_horas_base')
      .eq('activa', true);
    if (error) throw new Error(error.message);

    // Tareas de cada etapa (una consulta para toda la flota): el aviso dice
    // QUÉ incluye el servicio, no solo el número.
    const { data: etapasRows } = await this.supabase.service
      .from('aeronave_servicio_etapa')
      .select('aeronave_id, intervalo_hr, nombre, tareas');
    const etapasPorAvion = new Map<string, EtapaServicio[]>();
    for (const e of (etapasRows ?? []) as Array<Record<string, unknown>>) {
      const lista = etapasPorAvion.get(e.aeronave_id as string) ?? [];
      lista.push({
        intervalo_hr: Number(e.intervalo_hr),
        nombre: (e.nombre as string | null) ?? null,
        tareas: (e.tareas as string[] | null) ?? [],
      });
      etapasPorAvion.set(e.aeronave_id as string, lista);
    }

    for (const a of aviones ?? []) {
      // Un avión no tumba a los demás: la orden del siguiente sí se crea.
      try {
        await this.revisarProgramaDeServicio(
          config,
          a,
          etapasPorAvion.get(a.id as string) ?? [],
          mes,
          umbralHoras,
          hobbsPorAvion,
        );
      } catch (err) {
        this.logger.warn(
          `Programa de servicio de ${(a.matricula as string) ?? (a.id as string)} falló: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    // TBO de motores y hélices por HORAS y por CALENDARIO (tbo_fecha):
    // MISMO cálculo que el snapshot del avión (aircraft.componenteEstado) —
    // no duplicar aritmética. Ambas tablas llevan turm desde ago 2026.
    const DIAS_AVISO_TBO_FECHA = 60;
    for (const tabla of ['motor', 'helice'] as const) {
      // El select va tipado como string plano: el parser de tipos de
      // supabase no entiende el embed con este nivel de columnas.
      const cols: string =
        'id, aeronave_id, numero_serie, posicion, horas_totales, turm, tso_base, tbo_horas, tbo_fecha, aeronave_horas_ref, aeronave:aeronave_id(matricula)';
      const { data: comps, error: compsErr } = await this.supabase.service
        .from(tabla)
        .select(cols)
        .not('aeronave_id', 'is', null);
      if (compsErr) throw new Error(compsErr.message);
      for (const c of (comps ?? []) as unknown as Array<
        Record<string, unknown>
      >) {
        const matricula =
          unwrap(
            c.aeronave as
              | { matricula: string }
              | { matricula: string }[]
              | null,
          )?.matricula ?? '';
        const nombre = `${tabla === 'motor' ? 'Motor' : 'Hélice'} ${c.numero_serie as string} (${c.posicion as string})`;

        const tbo = Number(c.tbo_horas ?? 0);
        if (tbo > 0) {
          const hobbs = await this.hobbsDeAvion(
            c.aeronave_id as string,
            hobbsPorAvion,
          );
          const estado = this.aircraft.componenteEstado(c, hobbs, true);
          const restantes = estado.tbo_restante ?? tbo;
          const umbralTbo = Math.max(umbralHoras, 25);
          if (restantes <= umbralTbo) {
            await this.dispatch(
              config,
              `tbo:${tabla}:${c.id as string}:${mes}`,
              {
                tipo: 'vencimiento',
                titulo:
                  restantes <= 0
                    ? `TBO AGOTADO: ${tabla} de ${matricula}`
                    : `TBO cerca (${restantes} hrs): ${tabla} de ${matricula}`,
                cuerpo: `${nombre} · ${restantes <= 0 ? 'overhaul vencido' : `quedan ${restantes} hrs de TBO`}.`,
                data: {
                  aeronave_id: c.aeronave_id,
                  componente: tabla,
                  id: c.id,
                },
                link: `/admin/aircraft/${c.aeronave_id as string}`,
              },
            );
          }
        }

        // Límite CALENDARIO del overhaul ("TBO 12 años"): puede vencer por
        // fecha aunque falten horas. Día en corte Cancún; re-alerta 1/mes.
        if (c.tbo_fecha) {
          const dias = Math.round(
            (Date.parse(`${c.tbo_fecha as string}T00:00:00-05:00`) -
              Date.now()) /
              86_400_000,
          );
          if (dias <= DIAS_AVISO_TBO_FECHA) {
            await this.dispatch(
              config,
              `tbofecha:${tabla}:${c.id as string}:${mes}`,
              {
                tipo: 'vencimiento',
                titulo:
                  dias < 0
                    ? `Overhaul VENCIDO por fecha: ${tabla} de ${matricula}`
                    : `Overhaul vence por fecha (${dias} d): ${tabla} de ${matricula}`,
                cuerpo: `${nombre} · límite calendario ${c.tbo_fecha as string}${dias < 0 ? ' (ya venció)' : ''}.`,
                data: {
                  aeronave_id: c.aeronave_id,
                  componente: tabla,
                  id: c.id,
                },
                link: `/admin/aircraft/${c.aeronave_id as string}`,
              },
            );
          }
        }
      }
    }
  }

  /** Fondos de caja chica en saldo negativo (sobregiro invisible). */
  private async checkCajaNegativa(config: AlertConfig): Promise<void> {
    const hoy = dateOnly(new Date());
    const { data: fondos, error } = await this.supabase.service
      .from('caja_chica_fondo')
      .select(
        'id, usuario_id, moneda, activo, es_acumulada, usuario:usuario_id(nombre)',
      )
      .eq('activo', true)
      // Las cajas ACUMULADAS funcionan al revés (el saldo es lo por reponer y
      // crece con los gastos): "negativo" no significa sobregiro ahí.
      .eq('es_acumulada', false);
    if (error) throw new Error(error.message);
    if (!fondos || fondos.length === 0) return;

    const usuarioIds = fondos.map((f) => f.usuario_id as string);
    // OJO: caja_chica_movimiento no tiene columna `estado`; el saldo suma
    // TODOS los movimientos con `saldoCaja` (common/caja-chica-saldo.util),
    // la misma función del panel y de la app.
    // GASTOS «POR PAGAR» (invariante 93, revisión P13 del 19-oct-2026): con
    // la migración, un EFECTIVO por pagar vigente todavía no sale de la caja
    // y NO cuenta (`efectivoQueCuentaEnCaja`, la MISMA regla del libro); la
    // columna se nombra solo detrás de la sonda. Sin ella, como el 0.0.94.
    const conPorPagar = await porPagarDisponible(this.supabase.service);
    const [movsRes, gastosRes] = await Promise.all([
      this.supabase.service
        .from('caja_chica_movimiento')
        .select('fondo_id, tipo, monto'),
      this.supabase.service
        .from('gasto')
        .select(
          `usuario_captura_id, monto, moneda${conPorPagar ? ', fecha_gasto, por_pagar, conciliado' : ''}`,
        )
        .eq('medio_pago', 'EFECTIVO')
        .in('usuario_captura_id', usuarioIds),
    ]);
    // Un fallo parcial calcularía el saldo con la mitad de los datos y
    // dispararía alertas falsas de fondo negativo: mejor lanzar.
    if (movsRes.error) throw new Error(movsRes.error.message);
    if (gastosRes.error) throw new Error(gastosRes.error.message);
    const movs = movsRes.data;
    // Solo el efectivo que YA salió de la caja (sin los por pagar vigentes).
    const gastos = efectivoQueCuentaEnCaja(
      (gastosRes.data ?? []) as unknown as Array<Record<string, unknown>>,
      this.hoyCancun(),
      conPorPagar,
    );

    for (const f of fondos) {
      // Misma fórmula Y mismo universo de gastos que el panel y la app
      // (fuente única `saldoCaja`, 5-sep-2026; `efectivoQueCuentaEnCaja`,
      // 19-oct-2026).
      const movsDelFondo = ((movs ?? []) as Array<Record<string, unknown>>)
        .filter((m) => m.fondo_id === f.id)
        .map((m) => ({ tipo: String(m.tipo), monto: Number(m.monto) }));
      const efectivoDelUsuario = gastos
        .filter(
          (g) => g.usuario_captura_id === f.usuario_id && g.moneda === f.moneda,
        )
        .map((g) => ({ monto: Number(g.monto) }));
      const saldo = saldoCaja(movsDelFondo, efectivoDelUsuario);
      if (saldo < 0) {
        const nombre =
          unwrap(f.usuario as { nombre: string } | { nombre: string }[] | null)
            ?.nombre ?? 'usuario';
        await this.dispatch(config, `caja:${f.id as string}:${hoy}`, {
          tipo: 'alerta_sistema',
          titulo: `Caja chica en NEGATIVO: ${nombre}`,
          cuerpo: `Saldo ${saldo.toFixed(2)} ${f.moneda as string}. Registra la reposición o revisa los gastos en efectivo.`,
          data: { fondo_id: f.id, saldo },
          link: `/admin/caja-chica`,
        });
      }
    }
  }

  /** Bandeja de gastos sin avión: la meta del diseño es que SIEMPRE esté vacía. */
  private async checkGastosSinAvion(config: AlertConfig): Promise<void> {
    const hoy = dateOnly(new Date());
    // INICIO OFICIAL (invariante 86): mismo universo que la bandeja.
    const inicio = await inicioOficialDe(this.configuracion);
    let qg = this.supabase.service.from('gasto').select('id, monto, moneda');
    if (inicio) qg = qg.gte('fecha_gasto', inicio);
    // Mismo universo que la bandeja (invariante 90): un pago de AFAC marcado
    // lo paga VuelaTour — no es pendiente de avión (≡ esPagoAfac, trigger).
    if (await afacRealDisponible(this.supabase.service)) {
      qg = qg.eq('es_pago_afac', false);
    }
    const { data, error } = await qg
      .is('aeronave_id', null)
      // La tienda es otro negocio (invariante 153): sus gastos nunca
      // llevan avión, no son pendientes.
      .neq(COLUMNA_UNIDAD_NEGOCIO, UNIDAD_TIENDA)
      // MISMO criterio que el pre-cierre y la bandeja de pendientes de
      // expenses.service (o el conteo no cuadra): fuente única
      // `CATEGORIAS_GASTO_SIN_AVION` (empresa + INDIRECTO + PERSONAL_DUENO).
      // Antes la lista se escribía a mano aquí y el
      // `.or('categoria.neq.OTRO,vuelo_id.not.is.null')` dejaba pasar un
      // OTRO CON vuelo: gritaba "asígnale avión" a un dinero que desde el
      // 11-sep-2026 ya no es de ningún avión.
      .not('categoria', 'in', `(${CATEGORIAS_GASTO_SIN_AVION.join(',')})`);
    if (error) throw new Error(error.message);
    // Los repartidos manualmente (gasto_reparto) ya están asignados.
    const repartosAl = await fetchRepartos(
      this.supabase.service,
      (data ?? []).map((g) => g.id as string),
    );
    const pendientes = (data ?? []).filter(
      (g) => !repartosAl.has(g.id as string),
    );
    if (pendientes.length === 0) return;

    await this.dispatch(config, `gastos_sin_avion:${hoy}`, {
      tipo: 'alerta_sistema',
      titulo: `${pendientes.length} gasto(s) sin avión asignado`,
      cuerpo:
        'Estos gastos no se restan a ningún avión en el cierre. Asígnalos desde Gastos (bandeja de pendientes).',
      data: { count: pendientes.length },
      link: '/admin/expenses?pendientes=1',
    });
  }

  /**
   * Vuelos "estancados": programados cuya fecha ya pasó y siguen sin iniciar,
   * o EN_VUELO de días anteriores con lecturas incompletas (el autocierre
   * nocturno no pudo completarlos). Sin esto, sus horas e ingresos desaparecen
   * del cierre sin que nadie lo note.
   */
  private async checkVuelosEstancados(config: AlertConfig): Promise<void> {
    const hoyCancun = this.hoyCancun();
    // INICIO OFICIAL (invariante 86): pre-vuelo por `fecha_vuelo`, EN_VUELO
    // por `fecha_fin`; lo anterior al inicio deja de avisar.
    const inicio = await inicioOficialDe(this.configuracion);
    let qEnVuelo = this.supabase.service
      .from('vuelo')
      .select('id, folio, estado, origen_iata, destino_iata, fecha_vuelo');
    let qPreVuelo = this.supabase.service
      .from('vuelo')
      .select('id, folio, estado, origen_iata, destino_iata, fecha_vuelo');
    if (inicio) {
      qEnVuelo = qEnVuelo.gte('fecha_fin', corteTs(inicio));
      qPreVuelo = qPreVuelo.gte('fecha_vuelo', corteTs(inicio));
    }
    // Dos ejes a propósito: un EN_VUELO multi-día sigue en curso hasta su
    // último tramo (fecha_fin), pero un vuelo PRE-VUELO (COTIZADO/RESERVA/
    // CONFIRMADO) cuyo día 1 ya pasó significa que nadie capturó salida — no
    // despegó, y esperar al fin del itinerario retrasaría el aviso días.
    const [enVuelo, preVuelo] = await Promise.all([
      qEnVuelo
        .eq('estado', 'EN_VUELO')
        .eq('es_externo', false)
        .not('fecha_vuelo', 'is', null)
        .lt('fecha_fin', `${hoyCancun}T00:00:00-05:00`),
      qPreVuelo
        .in('estado', ['COTIZADO', 'RESERVA', 'CONFIRMADO'])
        .eq('es_externo', false)
        .not('fecha_vuelo', 'is', null)
        .lt('fecha_vuelo', `${hoyCancun}T00:00:00-05:00`),
    ]);
    if (enVuelo.error) throw new Error(enVuelo.error.message);
    if (preVuelo.error) throw new Error(preVuelo.error.message);
    const data = [...(enVuelo.data ?? []), ...(preVuelo.data ?? [])];
    // EN_VUELO cuyas lecturas faltantes están OMITIDAS (invariante 79): el
    // aviso no dice «faltan lecturas», dice que lo complete la oficina.
    const soloOmitidos = await this.vuelosSoloConOmitidos(
      (enVuelo.data ?? []).map((v) => v.id as string),
    );

    const semana = this.isoWeek(new Date());
    for (const v of data ?? []) {
      const esEnVuelo = v.estado === 'EN_VUELO';
      const porOmision = esEnVuelo && soloOmitidos.has(v.id as string);
      await this.dispatch(config, `zombi:${v.id as string}:${semana}`, {
        tipo: 'alerta_sistema',
        titulo: esEnVuelo
          ? `Vuelo #${v.folio as number} sigue EN VUELO (fecha pasada)`
          : `Vuelo #${v.folio as number} quedó ${v.estado as string} y su fecha ya pasó`,
        cuerpo: porOmision
          ? `${v.origen_iata as string} → ${v.destino_iata as string}: sus lecturas faltantes están OMITIDAS por la oficina (tacómetro omitido). Complétalo desde el detalle del vuelo para que entre al cierre.`
          : esEnVuelo
            ? `${v.origen_iata as string} → ${v.destino_iata as string}: faltan lecturas de llegada; complétalo o ajusta en Tacómetros en vivo. Sus horas no entran al cierre hasta completarse.`
            : `${v.origen_iata as string} → ${v.destino_iata as string}: complétalo si voló, reagéndalo o cancélalo. Si queda así, no cuenta en el cierre.`,
        data: { vuelo_id: v.id, folio: v.folio, estado: v.estado },
        link: `/admin/flights/${v.id as string}`,
      });
    }
  }

  /**
   * Vuelos (de `ids`) cuyos tramos vivos ya no exigen ninguna llegada porque
   * lo que falta está con tacómetro OMITIDO (invariante 79): `faltanLlegadas`
   * de la fuente única es false y hay al menos un omitido. UNA consulta en
   * lote. Sin la migración, o si la lectura falla, conjunto vacío (el aviso
   * sale con el texto de siempre: best-effort, nunca tumba la alerta).
   */
  private async vuelosSoloConOmitidos(ids: string[]): Promise<Set<string>> {
    const out = new Set<string>();
    if (ids.length === 0) return out;
    if (!(await tacoOmitidoDisponible(this.supabase.service))) return out;
    const { data, error } = await this.supabase.service
      .from('escala')
      .select(`vuelo_id, orden, taco_llegada${colsTacoOmitido(true)}`)
      .in('vuelo_id', ids)
      .is('cancelada_at', null);
    if (error) {
      this.logger.warn(
        `vuelo_estancado: no se pudieron leer los tramos omitidos (${error.message}); el aviso sale con el texto de siempre`,
      );
      return out;
    }
    const porVuelo = new Map<string, Array<Record<string, unknown>>>();
    for (const e of (data ?? []) as unknown as Array<Record<string, unknown>>) {
      const id = e.vuelo_id as string;
      porVuelo.set(id, [...(porVuelo.get(id) ?? []), e]);
    }
    for (const [id, escalas] of porVuelo) {
      if (!faltanLlegadas(escalas) && escalas.some(esTramoOmitido)) out.add(id);
    }
    return out;
  }

  /**
   * COTIZACIÓN DE GRUPO desincronizada (4-sep-2026): grupos vivos por volar
   * (o volados hace ≤ 7 días) cuyos hijos vivos no cuadran con la cabecera
   * — Σ grupo_pax ≠ pasajeros_total, un hijo con `precio_desactualizado`
   * (la operación cambió el avión sin recotizar) o extras del grupo
   * editados fuera del grupo. Diagnóstico = fuente única `diagnosticoGrupo`
   * (la misma que pinta `avisos` en GET /grupos/:id). Dedupe semanal por
   * grupo (como los zombis): la oficina corrige desde el grupo.
   */
  private async checkGrupoDesincronizado(config: AlertConfig): Promise<void> {
    const hoy = this.hoyCancun();
    const desde = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
    const { data: grupos, error } = await this.supabase.service
      .from('vuelo_grupo')
      .select('id, folio, nombre, pasajeros_total, extras_grupo, fecha_vuelo')
      .is('cancelado_at', null)
      .gte('fecha_vuelo', desde)
      .order('fecha_vuelo', { ascending: true })
      .limit(200);
    if (error) throw new Error(error.message);
    if (!grupos || grupos.length === 0) return;
    const { data: hijos, error: hErr } = await this.supabase.service
      .from('vuelo')
      .select(
        'id, folio, grupo_id, grupo_posicion, grupo_pax, estado, extras, calculo_snapshot',
      )
      .in(
        'grupo_id',
        grupos.map((g) => g.id as string),
      )
      .neq('estado', 'CANCELADO');
    if (hErr) throw new Error(hErr.message);
    const porGrupo = new Map<string, HijoDiagnostico[]>();
    for (const h of hijos ?? []) {
      const gid = h.grupo_id as string;
      const lista = porGrupo.get(gid) ?? [];
      lista.push({
        posicion: (h.grupo_posicion as number | null) ?? null,
        folio: (h.folio as number | null) ?? null,
        grupo_pax: (h.grupo_pax as number | null) ?? null,
        extras: h.extras,
        calculo_snapshot: h.calculo_snapshot,
      });
      porGrupo.set(gid, lista);
    }
    // SOBRES de cobro (Fase 2, 4-sep-2026): Σ partes == sobre y ninguna
    // parte en un hijo CANCELADO (se consultan las partes de TODOS los hijos,
    // cancelados incluidos — justo ahí está el problema). Misma fuente única
    // `diagnosticoSobres` que el detalle del grupo y el pre-cierre.
    const sobresPorGrupo = await this.sobresParaDiagnostico(
      grupos.map((g) => g.id as string),
    );
    const semana = this.isoWeek(new Date());
    for (const g of grupos) {
      const lista = porGrupo.get(g.id as string) ?? [];
      const sobresGrupo = sobresPorGrupo.get(g.id as string) ?? [];
      if (lista.length === 0 && sobresGrupo.length === 0) continue;
      const problemas: ProblemaGrupo[] = [
        ...(lista.length > 0
          ? diagnosticoGrupo(
              {
                pasajeros_total: Number(g.pasajeros_total) || 0,
                extras_grupo: normalizarExtrasGrupo(g.extras_grupo),
              },
              lista,
            )
          : []),
        ...diagnosticoSobres((g.folio as number | null) ?? null, sobresGrupo),
      ];
      if (problemas.length === 0) continue;
      const detalle = problemas
        .slice(0, 4)
        .map((p) => p.detalle)
        .join(' ');
      await this.dispatch(
        config,
        `grupo_desincronizado:${g.id as string}:${semana}`,
        {
          tipo: 'alerta_sistema',
          titulo: `Grupo G-${g.folio as number} desincronizado (${problemas.length} pendiente${problemas.length === 1 ? '' : 's'})`,
          cuerpo: `${g.nombre as string} · ${this.fmtFechaCorta((g.fecha_vuelo as string | null) ?? hoy)}: ${detalle} Corrígelo desde el detalle del grupo (revisar/recotizar).`,
          data: {
            grupo_id: g.id,
            grupo_folio: g.folio,
            problemas: problemas.map((p) => ({
              tipo: p.tipo,
              folio: p.folio ?? null,
              posicion: p.posicion ?? null,
              sobre_id: p.sobre_id ?? null,
            })),
          },
          link: `/admin/quotes/grupo/${g.id as string}`,
        },
      );
    }
  }

  /** Sobres de cobro de estos grupos con sus partes (monto + si el hijo está cancelado). */
  private async sobresParaDiagnostico(
    grupoIds: string[],
  ): Promise<Map<string, SobreDiagnostico[]>> {
    const out = new Map<string, SobreDiagnostico[]>();
    if (grupoIds.length === 0) return out;
    const { data: sobres, error } = await this.supabase.service
      .from('cobro_grupo')
      .select('id, grupo_id, monto, moneda, fecha_cobro')
      .in('grupo_id', grupoIds)
      .limit(2000);
    if (error) throw new Error(error.message);
    if (!sobres || sobres.length === 0) return out;
    const { data: partes, error: pErr } = await this.supabase.service
      .from('cobro_vuelo')
      .select('cobro_grupo_id, monto, vuelo:vuelo!vuelo_id(estado)')
      .in(
        'cobro_grupo_id',
        sobres.map((s) => s.id as string),
      )
      .limit(10000);
    if (pErr) throw new Error(pErr.message);
    const partesPorSobre = new Map<
      string,
      Array<{ monto: number; cancelado: boolean }>
    >();
    for (const p of (partes ?? []) as Array<Record<string, unknown>>) {
      const sid = p.cobro_grupo_id as string;
      const lista = partesPorSobre.get(sid) ?? [];
      lista.push({
        monto: Number(p.monto) || 0,
        cancelado:
          unwrap(p.vuelo as { estado?: string } | { estado?: string }[] | null)
            ?.estado === 'CANCELADO',
      });
      partesPorSobre.set(sid, lista);
    }
    for (const s of sobres) {
      const gid = s.grupo_id as string;
      const lista = out.get(gid) ?? [];
      lista.push({
        id: s.id as string,
        monto: Number(s.monto) || 0,
        moneda: (s.moneda as string) ?? 'USD',
        fecha_cobro: (s.fecha_cobro as string | null) ?? null,
        partes: partesPorSobre.get(s.id as string) ?? [],
      });
      out.set(gid, lista);
    }
    return out;
  }

  /** Día actual en hora Cancún (YYYY-MM-DD): el corte del negocio nunca es UTC. */
  private hoyCancun(): string {
    return new Date().toLocaleDateString('en-CA', {
      timeZone: 'America/Cancun',
    });
  }

  /** Semana ISO (YYYY-Www) para deduplicar alertas que re-avisan semanalmente. */
  private isoWeek(d: Date): string {
    const date = new Date(
      Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()),
    );
    const dayNum = date.getUTCDay() || 7;
    date.setUTCDate(date.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
    const week = Math.ceil(
      ((date.getTime() - yearStart.getTime()) / 86400000 + 1) / 7,
    );
    return `${date.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
  }

  // ===== Despacho + dedupe =====

  /**
   * Persiste + emite por socket (siempre, para el centro de notificaciones) y
   * envía email si el canal lo incluye. Deduplica por dedupeKey para no
   * repetir. La clave se marca DESPUÉS de una entrega exitosa: antes se
   * consumía primero (markIfNew) y, si la entrega fallaba (BD/socket/email
   * caídos), la alerta se perdía PARA SIEMPRE. Ahora, si nada se entregó, la
   * clave queda libre y el siguiente run reintenta.
   */
  private async dispatch(
    config: AlertConfig,
    dedupeKey: string,
    notif: NotificationInput,
  ): Promise<void> {
    if (await this.yaEmitida(dedupeKey)) return;

    const roles = config.roles.length > 0 ? config.roles : ['ADMIN'];
    // Entregas = notificaciones persistidas + correos enviados.
    let entregas = 0;
    for (const rol of roles) {
      entregas += await this.notifications.notifyRole(rol as Rol, notif);
    }

    if (config.canal === 'email' || config.canal === 'ambos') {
      try {
        entregas += await this.emailToRoles(roles, notif);
      } catch (err) {
        // El email NO tumba el despacho: si el socket ya entregó, se marca
        // igual (repetir el socket sería peor que perder el correo).
        this.logger.warn(
          `Email de alerta ${config.clave} (${dedupeKey}) falló: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    if (entregas === 0) {
      this.logger.warn(
        `Alerta ${config.clave} (${dedupeKey}) sin entregas: se reintentará en el siguiente run`,
      );
      return;
    }
    await this.markIfNew(dedupeKey, config.clave);
  }

  /** Correos por rol. Devuelve cuántos se enviaron (fallos por destinatario no tumban al resto). */
  private async emailToRoles(
    roles: string[],
    notif: NotificationInput,
  ): Promise<number> {
    const { data, error } = await this.supabase.service
      .from('usuario')
      .select('email')
      .in('rol', roles)
      .eq('estado', 'ACTIVO')
      // Externos sin acceso (doc 3.7): fuera de correos por rol, igual que
      // notifyRole los excluye del socket/push.
      .eq('es_piloto_externo', false);
    if (error) throw new Error(error.message);
    const emails = [
      ...new Set((data ?? []).map((u) => u.email).filter(Boolean)),
    ];
    const subject = `VuelaTour · ${notif.titulo}`;
    let enviados = 0;
    for (const to of emails) {
      try {
        await this.email.sendAlert(
          to,
          subject,
          notif.titulo,
          notif.cuerpo ?? '',
        );
        enviados += 1;
      } catch (err) {
        this.logger.warn(
          `Email de alerta a ${to} falló: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return enviados;
  }

  /** ¿La dedupeKey ya fue emitida antes? (consulta sin consumir la clave). */
  private async yaEmitida(dedupeKey: string): Promise<boolean> {
    const { count, error } = await this.supabase.service
      .from('alerta_emitida')
      .select('dedupe_key', { count: 'exact', head: true })
      .eq('dedupe_key', dedupeKey);
    if (error) throw new Error(error.message);
    return (count ?? 0) > 0;
  }

  /** Inserta la dedupeKey; devuelve true solo si es nueva (no emitida antes). */
  /**
   * Documentos CRÍTICOS ya vencidos (por fecha): aviso diario a admin y
   * coordinación con dedupe SEMANAL por documento. Política ago 2026: el
   * crítico vencido ya no bloquea la asignación (la autoridad puede
   * autorizar vuelos limitados) — este aviso y el semáforo NO APTO del
   * avión son la vigilancia para que se arregle rápido.
   */
  private async checkCriticosVencidos(): Promise<void> {
    // Reusa el motor de vencimientos: computa el estado VENCIDO para FECHA
    // Y por HORAS (motor), y `tipo.es_critico` ya es el EFECTIVO (override
    // por documento ?? tipo). Así no se duplica la lógica ni se ignora el
    // override, y los críticos vencidos por horas también se cubren.
    const { data: vencidos } = await this.expirations.list({
      estado: EstadoVencimiento.VENCIDO,
      limit: 500,
      offset: 0,
    });
    const criticos = vencidos.filter((v) => v.tipo?.es_critico === true);
    if (criticos.length === 0) return;

    // Nombres del objetivo (matrícula/piloto/motor) en lote.
    const aeronaveIds = new Set<string>();
    const pilotoIds = new Set<string>();
    const motorIds = new Set<string>();
    for (const v of criticos) {
      if (v.aeronave_id) aeronaveIds.add(v.aeronave_id);
      if (v.piloto_id) pilotoIds.add(v.piloto_id);
      if (v.motor_id) motorIds.add(v.motor_id);
    }
    const [aeronaves, pilotos, motores] = await Promise.all([
      aeronaveIds.size
        ? this.supabase.service
            .from('aeronave')
            .select('id, matricula')
            .in('id', [...aeronaveIds])
        : Promise.resolve({ data: [] as { id: string; matricula: string }[] }),
      pilotoIds.size
        ? this.supabase.service
            .from('usuario')
            .select('id, nombre')
            .in('id', [...pilotoIds])
        : Promise.resolve({ data: [] as { id: string; nombre: string }[] }),
      motorIds.size
        ? this.supabase.service
            .from('motor')
            .select('id, numero_serie')
            .in('id', [...motorIds])
        : Promise.resolve({
            data: [] as { id: string; numero_serie: string }[],
          }),
    ]);
    const matPorId = new Map(
      (aeronaves.data ?? []).map(
        (a) => [a.id, a.matricula] as [string, string],
      ),
    );
    const pilPorId = new Map(
      (pilotos.data ?? []).map((p) => [p.id, p.nombre] as [string, string]),
    );
    const motPorId = new Map(
      (motores.data ?? []).map(
        (m) => [m.id, m.numero_serie] as [string, string],
      ),
    );

    const semana = this.isoWeek(new Date());
    for (const v of criticos) {
      const moSerie = v.motor_id ? motPorId.get(v.motor_id) : null;
      const objetivo: string =
        (v.aeronave_id ? matPorId.get(v.aeronave_id) : null) ??
        (v.piloto_id ? pilPorId.get(v.piloto_id) : null) ??
        (moSerie ? `motor ${moSerie}` : 'general');
      // Redacción según el objetivo: "el avión" solo si es de aeronave.
      const sujeto = v.aeronave_id
        ? 'El avión se marca como pendiente de arreglo (se puede volar si la autoridad lo permite)'
        : 'Queda como pendiente de arreglo';
      const venceTxt = v.fecha_vencimiento
        ? `venció el ${this.fmtFechaCorta(v.fecha_vencimiento)}`
        : v.horas_limite != null
          ? `superó su límite de ${v.horas_limite} h`
          : 'está vencido';
      const key = `critico_vencido:${v.id}:${semana}`;
      if (!(await this.markIfNew(key, 'critico_vencido'))) continue;
      for (const rol of [Rol.ADMIN, Rol.COORDINADOR]) {
        await this.notifications.notifyRole(rol, {
          tipo: 'alerta_sistema',
          titulo: `${objetivo}: documento crítico VENCIDO`,
          cuerpo: `${v.tipo?.nombre ?? 'Documento'} ${venceTxt}. ${sujeto} — renuévalo cuanto antes.`,
          data: { vencimiento_id: v.id },
          link: '/admin/expirations',
        });
      }
    }
  }

  /** Fecha corta es-MX (dd/mm/aaaa) desde un YYYY-MM-DD, sin corrimiento. */
  private fmtFechaCorta(iso: string): string {
    const s = iso.slice(0, 10);
    const [y, m, d] = s.split('-');
    return d && m && y ? `${d}/${m}/${y}` : s;
  }

  private async markIfNew(dedupeKey: string, clave: string): Promise<boolean> {
    const { error } = await this.supabase.service
      .from('alerta_emitida')
      .insert({ dedupe_key: dedupeKey, clave });
    if (error) {
      if (error.code === '23505') return false; // ya emitida
      throw new Error(error.message);
    }
    return true;
  }

  // ===== Config =====

  async getConfig(clave: string): Promise<AlertConfig | null> {
    const { data, error } = await this.supabase.service
      .from('alerta_config')
      .select(
        'clave, descripcion, activa, canal, roles, dias_anticipacion, horas_anticipacion',
      )
      .eq('clave', clave)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data ?? null;
  }

  async listConfig(): Promise<AlertConfig[]> {
    const { data, error } = await this.supabase.service
      .from('alerta_config')
      .select(
        'clave, descripcion, activa, canal, roles, dias_anticipacion, horas_anticipacion',
      )
      .order('clave');
    if (error) throw new Error(error.message);
    return data ?? [];
  }

  async updateConfig(
    clave: string,
    patch: Record<string, unknown>,
    userId: string,
  ): Promise<AlertConfig> {
    const { data, error } = await this.supabase.service
      .from('alerta_config')
      .update({
        ...patch,
        updated_by: userId,
        updated_at: new Date().toISOString(),
      })
      .eq('clave', clave)
      .select(
        'clave, descripcion, activa, canal, roles, dias_anticipacion, horas_anticipacion',
      )
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw new Error(`Alerta ${clave} no encontrada`);
    return data;
  }
}
