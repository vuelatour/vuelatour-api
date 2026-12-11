import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  StreamableFile,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Rol } from '../../common/types/auth.types';
import type { AuthenticatedUser } from '../../common/types/auth.types';
import {
  CreateInventarioItemDto,
  CreateMovimientoDto,
  CreateUbicacionDto,
  EliminarMovimientoDto,
  EmpaqueInputDto,
  ImportarInventarioDto,
  ListInventarioQuery,
  ListMovimientosQuery,
  ListUbicacionesQuery,
  MoverUbicacionDto,
  OrdenUbicacionesDto,
  ResumenItemQuery,
  TiendaResumenQuery,
  UpdateEmpaqueDto,
  UpdateInventarioItemDto,
  CorregirCantidadMovimientoDto,
  UpdateMovimientoCostoDto,
  UpdateUbicacionDto,
} from './dto/inventory.dto';
import { ExtraerCompraDto, ImportarCompraDto } from './dto/compras.dto';
import { InventoryService } from './inventory.service';
import { ComprasService } from './compras.service';
import { InventarioMasivoService } from './inventario-masivo.service';
import { TiendaBalanceService } from './tienda-balance.service';

const OFICINA = [
  Rol.ADMIN,
  Rol.COORDINADOR,
  Rol.ANALISTA,
  Rol.FACTURACION,
  Rol.SOCIO,
  Rol.MECANICO,
];

/**
 * El DINERO de la tienda «Air Shop» (balance, ventas, Excel; 10-dic-2026,
 * invariante 153): quien lleva la tienda. Los mismos roles que Compras de
 * la tienda (`ComprasController`); el SOCIO y el MECANICO consultan el
 * inventario, no la utilidad ni los gastos. Dirección pasa el guard.
 */
const ROLES_DINERO_TIENDA = [Rol.ADMIN, Rol.COORDINADOR];

const XLSX_MIME =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

@ApiTags('Inventory')
@ApiBearerAuth()
@Controller({ path: 'inventory', version: '1' })
export class InventoryController {
  constructor(
    private readonly inventory: InventoryService,
    private readonly compras: ComprasService,
    private readonly masivo: InventarioMasivoService,
    private readonly tiendaBalanceSvc: TiendaBalanceService,
  ) {}

  @Post('compras/extraer')
  @Roles(Rol.ADMIN, Rol.MECANICO)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Extrae líneas de producto de un PDF de compra (IA)',
  })
  extraerCompra(
    @Body() dto: ExtraerCompraDto,
    @CurrentUser() c: AuthenticatedUser,
  ) {
    return this.compras.extraer(dto, c.userId);
  }

  @Post('compras/importar')
  @Roles(Rol.ADMIN, Rol.MECANICO)
  @ApiOperation({
    summary: 'Crea ítems (si faltan) y registra entradas desde una compra',
  })
  importarCompra(
    @Body() dto: ImportarCompraDto,
    @CurrentUser() c: AuthenticatedUser,
  ) {
    return this.compras.importar(dto, c.userId);
  }

  // Escaneo: un código identifica UNA cosa en bodega (ítem/unidad o empaque).
  // Ruta literal antes de cualquier ':id'.
  @Get('codigo/:codigo')
  @Roles(...OFICINA)
  @ApiOperation({
    summary:
      'Busca por código de barras (unidad o empaque) entre ítems y empaques ACTIVOS. 200 { tipo: ITEM|EMPAQUE, item (detalle con empaques[]), empaque | null } · 404 "Código no registrado".',
  })
  buscarPorCodigo(@Param('codigo') codigo: string) {
    return this.inventory.buscarPorCodigo(codigo);
  }

  // ===== Tienda VuelaTour y ubicaciones de bodega (25-sep-2026) =====
  // Rutas literales (convención del repo: antes de cualquier ':id').

  @Get('tienda/resumen')
  @Roles(...OFICINA)
  @ApiOperation({
    summary:
      'Utilidad de la tienda VuelaTour: lo cobrado a los aviones − el costo de lo que salió (último precio de compra), en PESOS al T.C. oficial del día de cada venta (utilidad_mxn). utilidad_usd = respaldo de movimientos sin T.C.; utilidad_usd_original = el USD de las ventas USD-sobre-USD (dato secundario, jamás sumado). desde/hasta opcionales (YYYY-MM-DD, día Cancún); sin fechas = todo el historial. Incluye el margen vigente (inventario_margen_venta_pct) y regla_costo.',
  })
  tiendaResumen(@Query() q: TiendaResumenQuery) {
    return this.inventory.tiendaResumen(q);
  }

  // ===== Balance de la tienda «Air Shop» (10-dic-2026, invariante 153) =====
  // La tienda es otro negocio: sus ventas, gastos y resultado. Dinero de la
  // tienda ⇒ solo quien la lleva (ADMIN/COORDINADOR; Dirección pasa).

  @Get('tienda/balance')
  @Roles(...ROLES_DINERO_TIENDA)
  @ApiOperation({
    summary:
      'Balance de la tienda «Air Shop» (10-dic-2026, invariante 153): ventas a los aviones, costo de lo vendido y utilidad de ventas (misma fuente que tienda/resumen, en pesos al T.C. del día de cada venta), gastos PROPIOS de la tienda (unidad_negocio = TIENDA sin compra y que no son refacción: restan), pagos de compras y mercancía por registrar (no restan: son inventario), resultado en pesos (null si un gasto en dólares no tiene T.C.), lo cargado a los aviones y el inventario a costo de hoy. desde/hasta opcionales (YYYY-MM-DD, día Cancún); sin fechas = todo el historial. Solo ADMIN y COORDINADOR.',
  })
  tiendaBalance(@Query() q: TiendaResumenQuery) {
    return this.tiendaBalanceSvc.balance(q);
  }

  @Get('tienda/balance.xlsx')
  @Roles(...ROLES_DINERO_TIENDA)
  @ApiOperation({
    summary:
      'El balance de la tienda «Air Shop» en Excel (hojas Resumen, Ventas, Gastos e Inventario). Mismos números que tienda/balance. Solo ADMIN y COORDINADOR.',
  })
  async tiendaBalanceXlsx(
    @Query() q: TiendaResumenQuery,
  ): Promise<StreamableFile> {
    const { buffer, filename } = await this.tiendaBalanceSvc.balanceXlsx(q);
    return new StreamableFile(buffer, {
      type: XLSX_MIME,
      disposition: `attachment; filename="${filename}"`,
    });
  }

  @Get('tienda/balance/libro')
  @Roles(...ROLES_DINERO_TIENDA)
  @ApiOperation({
    summary:
      'El balance de la tienda «Air Shop» como LIBRO JSON para verlo en pantalla como hoja de cálculo (11-dic-2026, invariante 154): el MISMO libro de tienda/balance.xlsx (hojas Resumen, Ventas, Gastos e Inventario; mismo payload, mismo libro en pyservices). Respuesta: {libro, desde, hasta, archivo} (desde/hasta null = todo el historial). Mismos parámetros y mismos roles que la descarga: solo ADMIN y COORDINADOR.',
  })
  tiendaBalanceLibro(@Query() q: TiendaResumenQuery) {
    return this.tiendaBalanceSvc.balanceLibro(q);
  }

  @Get('tienda/ventas')
  @Roles(...ROLES_DINERO_TIENDA)
  @ApiOperation({
    summary:
      'Ventas de la tienda «Air Shop»: un renglón por cada cargo de bodega a un avión (fecha, matrícula, producto, cantidad, monto en su moneda y en pesos) con totales por moneda. Es el MISMO gasto que el avión tiene como costo: aquí solo se lee como ingreso de la tienda. desde/hasta opcionales. Solo ADMIN y COORDINADOR.',
  })
  tiendaVentas(@Query() q: TiendaResumenQuery) {
    return this.tiendaBalanceSvc.ventas(q);
  }

  @Get('ubicaciones')
  @Roles(...OFICINA)
  @ApiOperation({
    summary:
      'Catálogo de ubicaciones de bodega por orden, con sus productos ACTIVOS. incluir_inactivas=true trae también las desactivadas. 503 MIGRACION_PENDIENTE sin la migración 20260925000001.',
  })
  listUbicaciones(@Query() q: ListUbicacionesQuery) {
    return this.inventory.listUbicaciones(q.incluir_inactivas === true);
  }

  @Post('ubicaciones')
  @Roles(Rol.ADMIN, Rol.MECANICO)
  @ApiOperation({
    summary:
      'Alta de una ubicación { nombre, orden? } (orden default = al final). 409 UBICACION_DUPLICADA (sin distinguir acentos ni mayúsculas).',
  })
  createUbicacion(
    @Body() dto: CreateUbicacionDto,
    @CurrentUser() c: AuthenticatedUser,
  ) {
    return this.inventory.createUbicacion(dto, c.userId);
  }

  // Literal ANTES de `ubicaciones/:id` (convención del repo).
  @Put('ubicaciones/orden')
  @Roles(Rol.ADMIN, Rol.MECANICO)
  @ApiOperation({
    summary:
      'Reordena el catálogo en UNA llamada { ids }: todas las ubicaciones ACTIVAS en su nuevo orden (puede incluir inactivas; las que no vengan quedan al final). Se numeran 1..n y solo se escriben las que cambian. 200 = el catálogo completo (con inactivas). Falta una activa o viene un id que ya no existe ⇒ 409 UBICACIONES_CAMBIARON (details { faltan, desconocidos, repetidos }) sin escribir nada.',
  })
  reordenarUbicaciones(
    @Body() dto: OrdenUbicacionesDto,
    @CurrentUser() c: AuthenticatedUser,
  ) {
    return this.inventory.reordenarUbicaciones(dto.ids, c.userId);
  }

  @Patch('ubicaciones/:id')
  @Roles(Rol.ADMIN, Rol.MECANICO)
  @ApiOperation({
    summary:
      'Edita una ubicación { nombre?, orden?, activo? }: renombrar propaga el nombre a sus productos; desactivar con productos activos ⇒ 409 UBICACION_EN_USO. 404 UBICACION_NO_EXISTE · 409 UBICACION_DUPLICADA. Para borrarla: DELETE (solo sin productos).',
  })
  updateUbicacion(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateUbicacionDto,
    @CurrentUser() c: AuthenticatedUser,
  ) {
    return this.inventory.updateUbicacion(id, dto, c.userId);
  }

  @Delete('ubicaciones/:id')
  @Roles(Rol.ADMIN, Rol.MECANICO)
  @ApiOperation({
    summary:
      'Elimina DE VERDAD una ubicación que ningún producto usa (ni activo ni dado de baja). 200 { deleted: true, id, nombre }. Con productos ⇒ 409 UBICACION_EN_USO (details { productos, productos_activos }; mensaje: muévelos con «Mover a…» o, si son dados de baja, desactívala). 404 UBICACION_NO_EXISTE.',
  })
  deleteUbicacion(@Param('id', ParseUUIDPipe) id: string) {
    return this.inventory.deleteUbicacion(id);
  }

  @Post('items/mover-ubicacion')
  @Roles(Rol.ADMIN, Rol.MECANICO)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Mueve varios productos a una ubicación { item_ids (1–500), ubicacion_id } en UNA escritura. 200 { movidos, sin_cambio, no_encontrados[], inactivos[], ubicacion }. No mueve stock ni dinero. 404 UBICACION_NO_EXISTE · 400 UBICACION_INACTIVA.',
  })
  moverUbicacion(
    @Body() dto: MoverUbicacionDto,
    @CurrentUser() c: AuthenticatedUser,
  ) {
    return this.inventory.moverUbicacion(dto, c.userId);
  }

  @Get('items')
  @Roles(...OFICINA)
  @ApiOperation({
    summary:
      'List inventory items with computed stock + valuation. Por ítem: utilidad de la tienda en pesos (utilidad_mxn) y en dólares (utilidad_usd) por separado, y ubicación (texto a mostrar + ubicacion_id/_nombre/_legado con la migración 20260925000001). ?ubicacion=<id>|sin filtra.',
  })
  listItems(@Query() q: ListInventarioQuery) {
    return this.inventory.listItems(q);
  }

  @Get('items/export')
  @Roles(...OFICINA)
  @ApiOperation({ summary: 'Inventario valorizado en Excel (respeta filtros)' })
  async exportItems(@Query() q: ListInventarioQuery): Promise<StreamableFile> {
    const buffer = await this.inventory.itemsXlsx(q);
    return new StreamableFile(buffer, {
      type: XLSX_MIME,
      disposition: 'attachment; filename="inventario-valorizado.xlsx"',
    });
  }

  // ===== Alta masiva (plantilla + importar) — literales ANTES de 'items/:id' =====

  // COORDINADOR ve el menú Inventario del panel y opera la carga; SOCIO
  // solo consulta (no aparece aquí a propósito).
  @Get('items/plantilla.xlsx')
  @Roles(Rol.ADMIN, Rol.COORDINADOR, Rol.MECANICO)
  @ApiOperation({
    summary:
      'Plantilla Excel para el alta masiva de ítems (categorías reales y unidades sugeridas como listas; fila de ejemplo).',
  })
  async plantillaItems(): Promise<StreamableFile> {
    const buffer = await this.masivo.plantillaXlsx();
    return new StreamableFile(buffer, {
      type: XLSX_MIME,
      disposition: 'attachment; filename="plantilla-inventario.xlsx"',
    });
  }

  @Post('items/importar')
  @Roles(Rol.ADMIN, Rol.COORDINADOR, Rol.MECANICO)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Alta masiva desde la plantilla (máximo 200 filas por archivo). confirmar=false (default): solo PREVIEW fila por fila (OK/ERROR/DUPLICADO + mensajes); confirmar=true: crea las filas OK (ítem + empaque + ENTRADA inicial) en lotes, idempotente.',
  })
  importarItems(
    @Body() dto: ImportarInventarioDto,
    @CurrentUser() c: AuthenticatedUser,
  ) {
    return this.masivo.importar(dto, c.userId);
  }

  @Post('items')
  @Roles(Rol.ADMIN, Rol.MECANICO)
  @ApiOperation({
    summary: 'Create inventory item (ADMIN or MECANICO); acepta empaques[]',
  })
  createItem(
    @Body() dto: CreateInventarioItemDto,
    @CurrentUser() c: AuthenticatedUser,
  ) {
    return this.inventory.createItem(dto, c.userId);
  }

  @Get('movimientos')
  @Roles(...OFICINA)
  @ApiOperation({ summary: 'Cardex: list inventory movements (filterable)' })
  listMovimientos(@Query() q: ListMovimientosQuery) {
    return this.inventory.listMovimientos(q);
  }

  @Get('movimientos/export')
  @Roles(...OFICINA)
  @ApiOperation({ summary: 'Cardex en Excel (respeta filtros)' })
  async exportMovimientos(
    @Query() q: ListMovimientosQuery,
  ): Promise<StreamableFile> {
    const buffer = await this.inventory.movimientosXlsx(q);
    return new StreamableFile(buffer, {
      type: XLSX_MIME,
      disposition: 'attachment; filename="cardex.xlsx"',
    });
  }

  // Sufijo literal declarado ANTES de 'items/:id' (convención del repo).
  @Get('items/:id/cardex-libro.xlsx')
  @Roles(...OFICINA)
  @ApiOperation({
    summary:
      'Cardex del ítem en formato LIBRO (Excel): bloque ENTRADAS | bloque SALIDAS con venta, remanente y ganancia por salida (costo = último precio de compra; pesos al T.C. oficial de cada día).',
  })
  async cardexLibro(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<StreamableFile> {
    const { buffer, filename } = await this.inventory.cardexLibroXlsx(id);
    return new StreamableFile(buffer, {
      type: XLSX_MIME,
      disposition: `attachment; filename="${filename}"`,
    });
  }

  // Resumen del producto para el detalle del panel (4-sep-2026). Literal
  // ANTES de 'items/:id'.
  @Get('items/:id/resumen')
  @Roles(...OFICINA)
  @ApiOperation({
    summary:
      'Ficha del producto: bloques COMPRAS | VENTAS (los mismos del cardex libro), RESUMEN por día (existencia al cierre + utilidad del día), totales, precio_vigente (último precio de compra y a cuánto sale la siguiente salida) y dinero_generado (vendido y utilidad) — mismos números que la hoja Inventario del Balance general. Montos en MXN al T.C. oficial de cada día. desde/hasta opcionales (YYYY-MM-DD, día Cancún).',
  })
  resumenItem(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() q: ResumenItemQuery,
  ) {
    return this.inventory.resumenItem(id, q);
  }

  @Get('items/:id')
  @Roles(...OFICINA)
  @ApiOperation({
    summary:
      'Detalle del ítem con cardex, empaques y valorizado (último precio de compra al T.C. oficial de hoy)',
  })
  getItem(@Param('id', ParseUUIDPipe) id: string) {
    return this.inventory.getItemDetail(id);
  }

  @Patch('items/:id')
  @Roles(Rol.ADMIN, Rol.MECANICO)
  @ApiOperation({ summary: 'Update inventory item (ADMIN or MECANICO)' })
  updateItem(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateInventarioItemDto,
    @CurrentUser() c: AuthenticatedUser,
  ) {
    return this.inventory.updateItem(id, dto, c.userId);
  }

  @Delete('items/:id')
  @Roles(Rol.ADMIN, Rol.MECANICO)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Soft delete item (activo=false). Libera su código de barras y desactiva sus empaques (liberando también sus códigos); queda rastro en notas.',
  })
  removeItem(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() c: AuthenticatedUser,
  ) {
    return this.inventory.softDeleteItem(id, c.userId);
  }

  // ===== Empaques (cajas) del ítem =====

  @Post('items/:id/empaques')
  @Roles(Rol.ADMIN, Rol.MECANICO)
  @ApiOperation({
    summary:
      'Agrega un empaque (caja de N) al ítem: nombre, factor (unidades por empaque) y su código de barras opcional (distinto al de la unidad).',
  })
  createEmpaque(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: EmpaqueInputDto,
    @CurrentUser() c: AuthenticatedUser,
  ) {
    return this.inventory.createEmpaque(id, dto, c.userId);
  }

  @Patch('items/:id/empaques/:empaqueId')
  @Roles(Rol.ADMIN, Rol.MECANICO)
  @ApiOperation({
    summary: 'Edita un empaque (nombre, factor, código, activo)',
  })
  updateEmpaque(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('empaqueId', ParseUUIDPipe) empaqueId: string,
    @Body() dto: UpdateEmpaqueDto,
    @CurrentUser() c: AuthenticatedUser,
  ) {
    return this.inventory.updateEmpaque(id, empaqueId, dto, c.userId);
  }

  @Delete('items/:id/empaques/:empaqueId')
  @Roles(Rol.ADMIN, Rol.MECANICO)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Borra un empaque sin movimientos. 409 si ya se usó en el cardex: desactívalo (activo=false).',
  })
  removeEmpaque(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('empaqueId', ParseUUIDPipe) empaqueId: string,
  ) {
    return this.inventory.deleteEmpaque(id, empaqueId);
  }

  @Post('items/:id/movimientos')
  @Roles(Rol.ADMIN, Rol.MECANICO)
  @ApiOperation({
    summary:
      'Registra un movimiento de cardex. SALIDA: costo = último precio de compra vigente el día de la salida (se guarda en la fila), T.C. oficial del día de la venta, requiere aeronave_id o para_flota; 400 SALIDA_ANTES_DE_LA_COMPRA si todas las compras con costo son posteriores. ENTRADA sin T.C. ⇒ T.C. oficial de su día. Por empaque: empaque_id + cantidad_empaques (cantidad = empaques × factor, en unidades).',
  })
  createMovimiento(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateMovimientoDto,
    @CurrentUser() c: AuthenticatedUser,
  ) {
    return this.inventory.createMovimiento(id, dto, c.userId);
  }

  // ===== Baja de un movimiento de cardex (21-sep-2026) =====
  // Literales ANTES de las rutas con ':movId' a secas (convención del repo).

  @Get('items/:id/movimientos-eliminados')
  @Roles(...OFICINA)
  @ApiOperation({
    summary:
      'Historial de movimientos de cardex ELIMINADOS del ítem: qué se borró, QUIÉN, CUÁNDO y con qué MOTIVO (desc). [] si la migración 20260921000001 aún no está aplicada.',
  })
  listMovimientosEliminados(@Param('id', ParseUUIDPipe) id: string) {
    return this.inventory.listMovimientosEliminados(id);
  }

  @Get('items/:id/movimientos/:movId/eliminacion')
  @Roles(Rol.ADMIN)
  @ApiOperation({
    summary:
      'VISTA PREVIA de la baja (solo lee): qué se eliminaría, cómo queda la existencia, si cambia el último precio de compra (cambia_precio_vigente) y qué gastos de bodega se van con el movimiento — o por qué NO se puede (code: MOVIMIENTO_DE_COMPRA, TIPO_NO_SOPORTADO, GASTO_BLOQUEADO, STOCK_NEGATIVO; CAMBIA_COSTO_FIFO ya no se emite desde el 0.0.36) y qué eliminar primero.',
  })
  previewEliminacionMovimiento(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('movId', ParseUUIDPipe) movId: string,
  ) {
    return this.inventory.previewEliminacionMovimiento(id, movId);
  }

  @Delete('items/:id/movimientos/:movId')
  @Roles(Rol.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Elimina un movimiento de cardex con JUSTIFICACIÓN (motivo 10-500) — SOLO ADMIN. Borra también los gastos REFACCION/BODEGA que generó, en UNA transacción, y deja bitácora (quién, cuándo, motivo, snapshots). 409 con code estable si algún candado aplica; 503 si falta la migración 20260921000001.',
  })
  eliminarMovimiento(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('movId', ParseUUIDPipe) movId: string,
    @Body() dto: EliminarMovimientoDto,
    @CurrentUser() c: AuthenticatedUser,
  ) {
    return this.inventory.eliminarMovimiento(id, movId, dto.motivo, c.userId);
  }

  // Sufijo literal ANTES de ':movId' a secas (convención del repo).
  @Patch('items/:id/movimientos/:movId/cantidad')
  @Roles(Rol.ADMIN)
  @ApiOperation({
    summary:
      'Corrige la CANTIDAD de una ENTRADA (27-nov-2026) — SOLO ADMIN. Costo, fecha y tipo no cambian; la cantidad anterior, quién y cuándo quedan en las notas. 409 MOVIMIENTO_DE_COMPRA (se corrige desde Compras), STOCK_NEGATIVO (la existencia quedaría negativa en algún punto; dice lo mínimo que puede quedar), STOCK_UBICACION_INSUFICIENTE, MOVIMIENTO_CAMBIO; 400 TIPO_NO_SOPORTADO (solo ENTRADA: una SALIDA se elimina y se recaptura) y SIN_CAMBIO.',
  })
  corregirCantidadMovimiento(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('movId', ParseUUIDPipe) movId: string,
    @Body() dto: CorregirCantidadMovimientoDto,
    @CurrentUser() c: AuthenticatedUser,
  ) {
    return this.inventory.corregirCantidadEntrada(id, movId, dto, c.userId);
  }

  @Patch('items/:id/movimientos/:movId')
  @Roles(Rol.ADMIN, Rol.MECANICO)
  @ApiOperation({
    summary:
      'Corrige el COSTO de una ENTRADA (moneda/costo/TC; cantidad/fecha/tipo jamás). 409 si nace de una compra (se corrige desde la compra). 409 ENTRADA_CON_SALIDAS (details.salidas) si alguna salida ya se cobró con este precio y no viene confirmar_salidas: true — esas salidas conservan su costo; el precio nuevo aplica a la existencia y a las siguientes salidas.',
  })
  updateCostoMovimiento(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('movId', ParseUUIDPipe) movId: string,
    @Body() dto: UpdateMovimientoCostoDto,
    @CurrentUser() c: AuthenticatedUser,
  ) {
    return this.inventory.updateCostoEntrada(id, movId, dto, c.userId);
  }
}
