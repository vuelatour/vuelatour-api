import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';
import { esDocumentoSeguro } from '../../common/poliza-vencida.util';
import {
  AmbitoDocumento,
  EstadoVencimiento,
  FormaVencimiento,
} from './dto/expirations.dto';
import type {
  CreateVencimientoDto,
  ListVencimientosQuery,
  UpdateVencimientoDto,
} from './dto/expirations.dto';

const COLS =
  'id, tipo_documento_id, aeronave_id, piloto_id, motor_id, vence_por, fecha_vencimiento, horas_limite, umbral_alerta_dias, referencia, archivo_url, notas, critico, created_at, updated_at';

/** Horas restantes a partir de las cuales un vencimiento por HORAS se marca PROXIMO. */
const HORAS_ALERTA = 25;

interface TipoInfo {
  id: string;
  nombre: string;
  ambito: AmbitoDocumento;
  es_critico: boolean;
  umbral_alerta_dias: number;
}

interface VencimientoRow {
  id: string;
  tipo_documento_id: string;
  aeronave_id: string | null;
  piloto_id: string | null;
  motor_id: string | null;
  vence_por: FormaVencimiento;
  fecha_vencimiento: string | null;
  horas_limite: string | null;
  umbral_alerta_dias: number | null;
  critico: boolean | null;
}

@Injectable()
export class ExpirationsService {
  private readonly logger = new Logger(ExpirationsService.name);

  constructor(private readonly supabase: SupabaseService) {}

  async list(filters: ListVencimientosQuery) {
    let q = this.supabase.service
      .from('vencimiento')
      .select(COLS)
      // Borrado suave (18-ago-2026): los eliminados no aparecen en NINGÚN
      // lector; ADMIN los restaura desde la ficha del avión.
      .is('deleted_at', null)
      .order('fecha_vencimiento', { ascending: true, nullsFirst: false })
      .range(filters.offset, filters.offset + filters.limit - 1);

    if (filters.aeronave_id) q = q.eq('aeronave_id', filters.aeronave_id);
    if (filters.piloto_id) q = q.eq('piloto_id', filters.piloto_id);
    if (filters.motor_id) q = q.eq('motor_id', filters.motor_id);
    if (filters.tipo_documento_id)
      q = q.eq('tipo_documento_id', filters.tipo_documento_id);

    const { data, error } = await q;
    if (error) throw new Error(error.message);

    const rows = (data ?? []) as VencimientoRow[];
    const tipos = await this.loadTipos(rows.map((r) => r.tipo_documento_id));
    const horasMotor = await this.loadMotorHoras(
      rows.map((r) => r.motor_id).filter((m): m is string => !!m),
    );

    let enriched = rows.map((r) => this.enrich(r, tipos, horasMotor));
    if (filters.ambito)
      enriched = enriched.filter((v) => v.tipo?.ambito === filters.ambito);
    if (filters.estado)
      enriched = enriched.filter((v) => v.estado === filters.estado);

    return {
      data: enriched,
      count: enriched.length,
      limit: filters.limit,
      offset: filters.offset,
    };
  }

  async findById(id: string) {
    const row = await this.fetchRow(id);
    const tipos = await this.loadTipos([row.tipo_documento_id]);
    const horasMotor = await this.loadMotorHoras(
      row.motor_id ? [row.motor_id] : [],
    );
    return this.enrich(row, tipos, horasMotor);
  }

  async create(dto: CreateVencimientoDto, userId: string) {
    const tipo = await this.requireTipo(dto.tipo_documento_id);
    this.assertTargetMatchesAmbito(tipo.ambito, dto);
    this.assertVencePorCoherente(dto);

    const { data, error } = await this.supabase.service
      .from('vencimiento')
      .insert({
        tipo_documento_id: dto.tipo_documento_id,
        aeronave_id: dto.aeronave_id ?? null,
        piloto_id: dto.piloto_id ?? null,
        motor_id: dto.motor_id ?? null,
        vence_por: dto.vence_por,
        // HORAS admite TAMBIÉN fecha calendario (pedido 4 ago 2026): un TBO
        // vence por horas O por tiempo, lo que ocurra primero.
        fecha_vencimiento:
          dto.vence_por === FormaVencimiento.PERMANENTE
            ? null
            : (dto.fecha_vencimiento ?? null),
        horas_limite:
          dto.vence_por === FormaVencimiento.HORAS ? dto.horas_limite : null,
        umbral_alerta_dias: dto.umbral_alerta_dias ?? null,
        referencia: dto.referencia ?? null,
        archivo_url: dto.archivo_url ?? null,
        // Override de crítico también en el ALTA (el DTO lo documenta; solo
        // update() lo respetaba y el alta lo descartaba en silencio).
        critico: dto.critico ?? null,
        notas: dto.notas ?? null,
        created_by: userId,
        updated_by: userId,
      })
      .select(COLS)
      .maybeSingle();
    if (error) {
      if (error.code === '23503')
        throw new BadRequestException(
          `Referenced entity not found: ${error.message}`,
        );
      if (error.code === '23514')
        throw new BadRequestException('Datos del vencimiento inconsistentes');
      throw new Error(error.message);
    }
    return this.findById((data as VencimientoRow).id);
  }

  async update(id: string, dto: UpdateVencimientoDto, userId: string) {
    if (Object.keys(dto).length === 0) return this.findById(id);
    const current = await this.fetchRow(id);

    const tipoId = dto.tipo_documento_id ?? current.tipo_documento_id;
    const tipo = await this.requireTipo(tipoId);
    const vencePor = dto.vence_por ?? current.vence_por;
    const merged = {
      tipo_documento_id: tipoId,
      vence_por: vencePor,
      aeronave_id:
        dto.aeronave_id !== undefined ? dto.aeronave_id : current.aeronave_id,
      piloto_id:
        dto.piloto_id !== undefined ? dto.piloto_id : current.piloto_id,
      motor_id: dto.motor_id !== undefined ? dto.motor_id : current.motor_id,
      fecha_vencimiento:
        dto.fecha_vencimiento !== undefined
          ? dto.fecha_vencimiento
          : current.fecha_vencimiento,
      horas_limite:
        dto.horas_limite !== undefined
          ? dto.horas_limite
          : current.horas_limite
            ? Number(current.horas_limite)
            : undefined,
    };
    this.assertTargetMatchesAmbito(tipo.ambito, merged);
    this.assertVencePorCoherente(merged);

    const patch: Record<string, unknown> = { ...dto, updated_by: userId };
    // Normaliza los campos de limite segun vence_por para no dejar datos
    // cruzados. HORAS conserva la fecha calendario opcional (TBO por tiempo).
    patch.fecha_vencimiento =
      vencePor === FormaVencimiento.PERMANENTE
        ? null
        : (merged.fecha_vencimiento ?? null);
    patch.horas_limite =
      vencePor === FormaVencimiento.HORAS ? merged.horas_limite : null;

    const { data, error } = await this.supabase.service
      .from('vencimiento')
      .update(patch)
      .eq('id', id)
      .select(COLS)
      .maybeSingle();
    if (error) {
      if (error.code === '23503')
        throw new BadRequestException(
          `Referenced entity not found: ${error.message}`,
        );
      if (error.code === '23514')
        throw new BadRequestException('Datos del vencimiento inconsistentes');
      throw new Error(error.message);
    }
    if (!data) throw new NotFoundException(`Vencimiento ${id} not found`);
    // Reemplazo/retiro del adjunto: el archivo ANTERIOR se borra del bucket
    // (best-effort, service key). Sin esto quedaba huérfano para siempre —
    // el dueño original es el único que podía borrarlo desde el navegador.
    const archivoAnterior = (current as { archivo_url?: string | null })
      .archivo_url;
    if (
      dto.archivo_url !== undefined &&
      archivoAnterior &&
      archivoAnterior !== dto.archivo_url
    ) {
      const { error: stErr } = await this.supabase.service.storage
        .from('documentos-flota')
        .remove([archivoAnterior]);
      if (stErr) {
        this.logger.warn(
          `No se pudo borrar el archivo anterior del vencimiento ${id}: ${stErr.message}`,
        );
      }
    }
    return this.findById(id);
  }

  /**
   * Borrado SUAVE (18-ago-2026, pedido del mecánico tras perder documentos
   * sin rastro): marca deleted_at/deleted_by, CONSERVA el archivo del bucket
   * (sin él, restaurar dejaría el documento sin adjunto) y todo queda
   * recuperable con restore(). Los lectores filtran deleted_at is null.
   */
  async remove(id: string, userId: string) {
    await this.fetchRow(id); // 404 si no existe o ya está eliminado
    const { error } = await this.supabase.service
      .from('vencimiento')
      .update({
        deleted_at: new Date().toISOString(),
        deleted_by: userId,
        updated_by: userId,
      })
      .eq('id', id);
    if (error) throw new Error(error.message);
    return { deleted: true, id };
  }

  /** Restaura un vencimiento eliminado (ADMIN/COORDINADOR). */
  async restore(id: string, userId: string) {
    const { data, error } = await this.supabase.service
      .from('vencimiento')
      .update({ deleted_at: null, deleted_by: null, updated_by: userId })
      .eq('id', id)
      .not('deleted_at', 'is', null)
      .select('id')
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data)
      throw new NotFoundException(
        `Vencimiento ${id} no está eliminado (o no existe)`,
      );
    return this.findById(id);
  }

  /**
   * Documentos criticos VENCIDOS de una aeronave (incluye sus motores) y/o de
   * un piloto. Lo usa el modulo de vuelos para bloquear asignacion/inicio
   * (doc 4.3). Lista vacia = no hay bloqueos.
   */
  async findBlockingExpirations(opts: {
    aeronaveId?: string;
    pilotoId?: string;
  }): Promise<
    Array<{
      id: string;
      tipo_nombre: string;
      objetivo: 'aeronave' | 'piloto' | 'motor';
    }>
  > {
    const { aeronaveId, pilotoId } = opts;
    if (!aeronaveId && !pilotoId) return [];

    let motorIds: string[] = [];
    if (aeronaveId) {
      const { data: motores, error: mErr } = await this.supabase.service
        .from('motor')
        .select('id')
        .eq('aeronave_id', aeronaveId);
      if (mErr) throw new Error(mErr.message);
      motorIds = (motores ?? []).map((m) => m.id as string);
    }

    const orParts: string[] = [];
    if (aeronaveId) orParts.push(`aeronave_id.eq.${aeronaveId}`);
    if (pilotoId) orParts.push(`piloto_id.eq.${pilotoId}`);
    if (motorIds.length > 0)
      orParts.push(`motor_id.in.(${motorIds.join(',')})`);

    const { data, error } = await this.supabase.service
      .from('vencimiento')
      .select(COLS)
      .is('deleted_at', null)
      .or(orParts.join(','));
    if (error) throw new Error(error.message);

    const rows = (data ?? []) as VencimientoRow[];
    const tipos = await this.loadTipos(rows.map((r) => r.tipo_documento_id));
    const horasMotor = await this.loadMotorHoras(
      rows.map((r) => r.motor_id).filter((m): m is string => !!m),
    );

    return rows
      .map((r) => this.enrich(r, tipos, horasMotor))
      .filter(
        (v) => v.estado === EstadoVencimiento.VENCIDO && v.tipo?.es_critico,
      )
      .map((v) => ({
        id: v.id,
        tipo_nombre: v.tipo?.nombre ?? 'Documento',
        objetivo: v.aeronave_id
          ? ('aeronave' as const)
          : v.piloto_id
            ? ('piloto' as const)
            : ('motor' as const),
      }));
  }

  /**
   * Variante EN LOTE de findBlockingExpirations para el listado de aeronaves
   * (semáforo APTO/NO APTO sin N+1): documentos CRÍTICOS VENCIDOS agrupados
   * por aeronave (incluye los de sus motores). Misma lógica de enriquecido.
   */
  async findBlockingExpirationsBulk(
    aeronaveIds: string[],
  ): Promise<Map<string, Array<{ id: string; tipo_nombre: string }>>> {
    const out = new Map<string, Array<{ id: string; tipo_nombre: string }>>();
    for (const id of aeronaveIds) out.set(id, []);
    if (aeronaveIds.length === 0) return out;

    const { data: motores, error: mErr } = await this.supabase.service
      .from('motor')
      .select('id, aeronave_id')
      .in('aeronave_id', aeronaveIds);
    if (mErr) throw new Error(mErr.message);
    const motorAvion = new Map(
      (motores ?? []).map((m) => [m.id as string, m.aeronave_id as string]),
    );

    const orParts = [`aeronave_id.in.(${aeronaveIds.join(',')})`];
    if (motorAvion.size > 0) {
      orParts.push(`motor_id.in.(${[...motorAvion.keys()].join(',')})`);
    }
    const { data, error } = await this.supabase.service
      .from('vencimiento')
      .select(COLS)
      .is('deleted_at', null)
      .or(orParts.join(','));
    if (error) throw new Error(error.message);

    const rows = (data ?? []) as VencimientoRow[];
    const tipos = await this.loadTipos(rows.map((r) => r.tipo_documento_id));
    const horasMotor = await this.loadMotorHoras(
      rows.map((r) => r.motor_id).filter((m): m is string => !!m),
    );

    for (const r of rows) {
      const v = this.enrich(r, tipos, horasMotor);
      if (v.estado !== EstadoVencimiento.VENCIDO || !v.tipo?.es_critico) {
        continue;
      }
      const avionId =
        v.aeronave_id ?? (v.motor_id ? motorAvion.get(v.motor_id) : null);
      if (!avionId) continue;
      out.get(avionId)?.push({
        id: v.id,
        tipo_nombre: v.tipo?.nombre ?? 'Documento',
      });
    }
    return out;
  }

  /**
   * Vigencia más lejana del documento «Seguro» de cada avión en «Permisos y
   * licencias» (3-dic-2026, 0.0.156). Solo la usa el semáforo para REDACTAR
   * la razón «póliza de seguro vencida» (`razonPolizaVencida`): si el
   * documento ya está vigente, lo que falta es la póliza de la tarjeta
   * «Seguros». NUNCA decide el apto. Best-effort: si la lectura falla
   * devuelve el mapa vacío (la razón sale sin citar el documento) — un texto
   * de apoyo no puede tumbar la ficha ni la lista de aviones.
   */
  async vigenciaDocumentoSeguro(
    aeronaveIds: string[],
  ): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (aeronaveIds.length === 0) return out;
    try {
      const { data, error } = await this.supabase.service
        .from('vencimiento')
        .select('aeronave_id, tipo_documento_id, fecha_vencimiento')
        .is('deleted_at', null)
        .in('aeronave_id', aeronaveIds)
        .not('fecha_vencimiento', 'is', null);
      if (error) throw new Error(error.message);
      const rows = (data ?? []) as Array<{
        aeronave_id: string | null;
        tipo_documento_id: string;
        fecha_vencimiento: string | null;
      }>;
      const tipos = await this.loadTipos(rows.map((r) => r.tipo_documento_id));
      for (const r of rows) {
        if (!r.aeronave_id || !r.fecha_vencimiento) continue;
        if (!esDocumentoSeguro(tipos.get(r.tipo_documento_id)?.nombre)) {
          continue;
        }
        if (r.fecha_vencimiento > (out.get(r.aeronave_id) ?? '')) {
          out.set(r.aeronave_id, r.fecha_vencimiento);
        }
      }
    } catch (e) {
      this.logger.warn(
        `vigenciaDocumentoSeguro: no se pudo leer (${(e as Error).message})`,
      );
      return new Map();
    }
    return out;
  }

  /**
   * URL firmada (1 h) de la copia del documento. El bucket es privado: el
   * panel pide esta URL al momento de VER, nunca la persiste.
   */
  async archivoSignedUrl(id: string): Promise<{ url: string }> {
    const row = await this.fetchRow(id);
    const path = (row as { archivo_url?: string | null }).archivo_url;
    if (!path) {
      throw new NotFoundException('Este vencimiento no tiene archivo adjunto');
    }
    const { data, error } = await this.supabase.service.storage
      .from('documentos-flota')
      .createSignedUrl(path, 3600);
    if (error || !data?.signedUrl) {
      throw new NotFoundException(
        `No se pudo firmar el archivo: ${error?.message ?? 'sin URL'}`,
      );
    }
    return { url: data.signedUrl };
  }

  // ============ helpers ============

  private async fetchRow(id: string): Promise<VencimientoRow> {
    const { data, error } = await this.supabase.service
      .from('vencimiento')
      .select(COLS)
      .eq('id', id)
      .is('deleted_at', null)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw new NotFoundException(`Vencimiento ${id} not found`);
    return data;
  }

  private async requireTipo(id: string): Promise<TipoInfo> {
    const { data, error } = await this.supabase.service
      .from('tipo_documento')
      .select('id, nombre, ambito, es_critico, umbral_alerta_dias')
      .eq('id', id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data)
      throw new BadRequestException(`Tipo de documento ${id} not found`);
    return data;
  }

  private async loadTipos(ids: string[]): Promise<Map<string, TipoInfo>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();
    const { data, error } = await this.supabase.service
      .from('tipo_documento')
      .select('id, nombre, ambito, es_critico, umbral_alerta_dias')
      .in('id', unique);
    if (error) throw new Error(error.message);
    return new Map((data as TipoInfo[]).map((t) => [t.id, t]));
  }

  /**
   * Horas de vida VIVAS por motor (invariante #1 del repo):
   * horas_totales + max(0, hobbs actual del avión − aeronave_horas_ref).
   * Leer solo horas_totales subestima y puede dejar pasar un documento
   * por HORAS ya vencido al asignar el avión.
   */
  private async loadMotorHoras(ids: string[]): Promise<Map<string, number>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();
    const { data, error } = await this.supabase.service
      .from('motor')
      .select('id, horas_totales, aeronave_horas_ref, aeronave_id')
      .in('id', unique);
    if (error) throw new Error(error.message);
    const motores = (data ?? []) as Array<{
      id: string;
      horas_totales: number | string;
      aeronave_horas_ref: number | string | null;
      aeronave_id: string | null;
    }>;

    const aeronaveIds = [
      ...new Set(
        motores.map((m) => m.aeronave_id).filter((a): a is string => !!a),
      ),
    ];
    const hobbsPorAvion = new Map<string, number>();
    await Promise.all(
      aeronaveIds.map(async (a) =>
        hobbsPorAvion.set(a, await this.currentHobbs(a)),
      ),
    );

    return new Map(
      motores.map((m) => {
        const ht = Number(m.horas_totales);
        const ref =
          m.aeronave_horas_ref != null ? Number(m.aeronave_horas_ref) : null;
        const hobbs = m.aeronave_id
          ? (hobbsPorAvion.get(m.aeronave_id) ?? 0)
          : 0;
        const vivas =
          ref != null ? Number((ht + Math.max(0, hobbs - ref)).toFixed(1)) : ht;
        return [m.id, vivas];
      }),
    );
  }

  /** Horas actuales (último Hobbs) de un avión = máximo tacómetro registrado. */
  private async currentHobbs(aeronaveId: string): Promise<number> {
    const { data, error } = await this.supabase.service
      .from('escala')
      .select(
        'taco_salida, taco_llegada, vuelo:vuelo_id!inner(aeronave_id, estado)',
      )
      .eq('vuelo.aeronave_id', aeronaveId)
      .neq('vuelo.estado', 'CANCELADO');
    if (error) throw new Error(error.message);
    let max = 0;
    for (const e of (data ?? []) as Array<Record<string, unknown>>) {
      for (const v of [e.taco_salida, e.taco_llegada]) {
        if (v != null) max = Math.max(max, Number(v));
      }
    }
    return Number(max.toFixed(1));
  }

  private enrich(
    row: VencimientoRow,
    tipos: Map<string, TipoInfo>,
    horasMotor: Map<string, number>,
  ) {
    const tipo = tipos.get(row.tipo_documento_id) ?? null;
    const motorHoras = row.motor_id
      ? (horasMotor.get(row.motor_id) ?? null)
      : null;
    const calc = this.computeEstado(
      row,
      tipo?.umbral_alerta_dias ?? 30,
      motorHoras,
    );
    // Crítico EFECTIVO: el override del DOCUMENTO manda sobre el tipo (las
    // reglas de la autoridad cambian por semana; null = hereda del tipo).
    const criticoEfectivo = row.critico ?? tipo?.es_critico ?? false;
    return {
      ...row,
      critico_efectivo: criticoEfectivo,
      tipo: tipo
        ? {
            nombre: tipo.nombre,
            ambito: tipo.ambito,
            // El panel pinta el badge "Crítico" desde aquí: efectivo, no el
            // crudo del tipo, para que el override se refleje en todas las
            // listas sin tocar consumidores.
            es_critico: criticoEfectivo,
          }
        : null,
      ...calc,
    };
  }

  private computeEstado(
    row: VencimientoRow,
    umbralTipo: number,
    motorHoras: number | null,
  ): {
    estado: EstadoVencimiento;
    dias_restantes: number | null;
    horas_restantes: number | null;
  } {
    if (row.vence_por === FormaVencimiento.PERMANENTE) {
      return {
        estado: EstadoVencimiento.PERMANENTE,
        dias_restantes: null,
        horas_restantes: null,
      };
    }

    if (row.vence_por === FormaVencimiento.FECHA && row.fecha_vencimiento) {
      const dias = this.diasHasta(row.fecha_vencimiento);
      const umbral = row.umbral_alerta_dias ?? umbralTipo;
      const estado =
        dias < 0
          ? EstadoVencimiento.VENCIDO
          : dias <= umbral
            ? EstadoVencimiento.PROXIMO
            : EstadoVencimiento.VIGENTE;
      return { estado, dias_restantes: dias, horas_restantes: null };
    }

    if (row.vence_por === FormaVencimiento.HORAS && row.horas_limite) {
      // Un TBO también puede vencer por CALENDARIO (fecha opcional, pedido
      // 4 ago 2026): manda lo que ocurra primero — el estado más grave gana.
      let porFecha: {
        estado: EstadoVencimiento;
        dias: number;
      } | null = null;
      if (row.fecha_vencimiento) {
        const dias = this.diasHasta(row.fecha_vencimiento);
        const umbral = row.umbral_alerta_dias ?? umbralTipo;
        porFecha = {
          dias,
          estado:
            dias < 0
              ? EstadoVencimiento.VENCIDO
              : dias <= umbral
                ? EstadoVencimiento.PROXIMO
                : EstadoVencimiento.VIGENTE,
        };
      }
      if (motorHoras === null) {
        return {
          estado: porFecha?.estado ?? EstadoVencimiento.INDETERMINADO,
          dias_restantes: porFecha?.dias ?? null,
          horas_restantes: null,
        };
      }
      const restantes =
        Math.round((Number(row.horas_limite) - motorHoras) * 100) / 100;
      const porHoras =
        restantes <= 0
          ? EstadoVencimiento.VENCIDO
          : restantes <= HORAS_ALERTA
            ? EstadoVencimiento.PROXIMO
            : EstadoVencimiento.VIGENTE;
      const severidad = [
        EstadoVencimiento.VIGENTE,
        EstadoVencimiento.PROXIMO,
        EstadoVencimiento.VENCIDO,
      ];
      const estado =
        porFecha != null &&
        severidad.indexOf(porFecha.estado) > severidad.indexOf(porHoras)
          ? porFecha.estado
          : porHoras;
      return {
        estado,
        dias_restantes: porFecha?.dias ?? null,
        horas_restantes: restantes,
      };
    }

    return {
      estado: EstadoVencimiento.INDETERMINADO,
      dias_restantes: null,
      horas_restantes: null,
    };
  }

  /** Dias enteros desde hoy (UTC) hasta la fecha dada. Negativo = ya vencio. */
  private diasHasta(fechaIso: string): number {
    const hoy = new Date();
    const hoyUtc = Date.UTC(
      hoy.getUTCFullYear(),
      hoy.getUTCMonth(),
      hoy.getUTCDate(),
    );
    const fecha = new Date(`${fechaIso}T00:00:00Z`).getTime();
    return Math.round((fecha - hoyUtc) / 86_400_000);
  }

  private assertTargetMatchesAmbito(
    ambito: AmbitoDocumento,
    target: {
      aeronave_id?: string | null;
      piloto_id?: string | null;
      motor_id?: string | null;
    },
  ): void {
    const map: Record<AmbitoDocumento, string | null | undefined> = {
      [AmbitoDocumento.AERONAVE]: target.aeronave_id,
      [AmbitoDocumento.PILOTO]: target.piloto_id,
      [AmbitoDocumento.MOTOR]: target.motor_id,
    };
    const expected = map[ambito];
    const others = (Object.keys(map) as AmbitoDocumento[])
      .filter((k) => k !== ambito)
      .map((k) => map[k]);
    if (!expected) {
      throw new BadRequestException(
        `El tipo es de ambito ${ambito}; falta el ${ambito.toLowerCase()}_id`,
      );
    }
    if (others.some((o) => !!o)) {
      throw new BadRequestException(
        `El tipo es de ambito ${ambito}; no debe llevar otro objetivo`,
      );
    }
  }

  private assertVencePorCoherente(dto: {
    vence_por: FormaVencimiento;
    fecha_vencimiento?: string | null;
    horas_limite?: number | null;
  }): void {
    if (dto.vence_por === FormaVencimiento.FECHA && !dto.fecha_vencimiento) {
      throw new BadRequestException(
        'vence_por=FECHA requiere fecha_vencimiento',
      );
    }
    if (
      dto.vence_por === FormaVencimiento.HORAS &&
      (dto.horas_limite === undefined ||
        dto.horas_limite === null ||
        dto.horas_limite <= 0)
    ) {
      throw new BadRequestException(
        'vence_por=HORAS requiere horas_limite > 0',
      );
    }
  }
}
