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
  Query,
  StreamableFile,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Rol } from '../../common/types/auth.types';
import type { AuthenticatedUser } from '../../common/types/auth.types';
import {
  CambiarMontoFondoDto,
  CerrarFondoDto,
  CreateCajaMovimientoDto,
  CreateFondoDto,
  ListFondosQuery,
  ReabrirFondoDto,
  UpdateCajaMovimientoDto,
  UpdateFondoDto,
} from './dto/caja-chica.dto';
import { CajaChicaService } from './caja-chica.service';
import { dispositionXlsx } from './caja-chica-reposicion-xlsx';

const LECTURA = [Rol.ADMIN, Rol.FACTURACION, Rol.SOCIO, Rol.COORDINADOR];
const GESTION = [Rol.ADMIN, Rol.FACTURACION];

const XLSX_MIME =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

@ApiTags('Caja chica')
@ApiBearerAuth()
@Controller({ path: 'caja-chica', version: '1' })
export class CajaChicaController {
  constructor(private readonly caja: CajaChicaService) {}

  @Get('me')
  @ApiOperation({
    summary: 'Mi fondo de caja chica (saldo + movimientos recientes)',
  })
  myFondo(@CurrentUser() c: AuthenticatedUser) {
    return this.caja.getMyFondo(c.userId);
  }

  @Get('elegibles')
  @Roles(...GESTION)
  @ApiOperation({
    summary:
      'Personas a las que se les puede abrir fondo (sin fila en caja_chica_fondo). ' +
      'Se deriva de la tabla real, no del flag usuario.tiene_fondo_caja.',
  })
  elegibles() {
    return this.caja.listElegibles();
  }

  @Get('fondos')
  @Roles(...LECTURA)
  @ApiOperation({ summary: 'List funds with computed balance' })
  listFondos(@Query() q: ListFondosQuery, @CurrentUser() c: AuthenticatedUser) {
    // Administración no ve la caja de Dirección (invariante 122).
    return this.caja.listFondos(q, c.rol, c.userId);
  }

  @Post('fondos')
  @Roles(...GESTION)
  @ApiOperation({
    summary: 'Open a petty-cash fund for a person (ADMIN/FACTURACION)',
  })
  createFondo(
    @Body() dto: CreateFondoDto,
    @CurrentUser() c: AuthenticatedUser,
  ) {
    return this.caja.createFondo(dto, c.userId, c.rol);
  }

  @Get('fondos/:id')
  @Roles(...LECTURA)
  @ApiOperation({
    summary:
      'Fund detail: balance + unified ledger (movements + cash expenses)',
  })
  getFondo(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() c: AuthenticatedUser,
  ) {
    return this.caja.getFondoDetail(id, c.rol, c.userId);
  }

  // Excel de lo PENDIENTE por reponer HOY (24-sep-2026): el mismo formato
  // que el de una reposición registrada, para descargarlo ANTES de reponer.
  @Get('fondos/:id/por-reponer.xlsx')
  @Roles(...GESTION)
  @ApiOperation({
    summary:
      'Excel de lo PENDIENTE por reponer hoy (gastos del libro desde la última reposición, en el orden del historial, con saldo por fila). Mismo formato que movimientos/:id/reposicion.xlsx.',
  })
  async porReponerXlsx(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() c: AuthenticatedUser,
  ): Promise<StreamableFile> {
    const { buffer, filename } = await this.caja.porReponerXlsx(id, c.rol);
    return new StreamableFile(buffer, {
      type: XLSX_MIME,
      disposition: dispositionXlsx(filename),
    });
  }

  // ===== Cierre guiado, reapertura y cambio de monto (23-dic-2026,
  // invariante 155). Cada acción deja su renglón en la bitácora del fondo.
  @Get('fondos/:id/cierre')
  @Roles(...GESTION)
  @ApiOperation({
    summary:
      'Vista previa del cierre de una caja: efectivo que conserva, lo que se le debe, gastos sin reponer y si algo impide cerrarla.',
  })
  previewCierre(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() c: AuthenticatedUser,
  ) {
    return this.caja.previewCierre(id, c.rol);
  }

  @Post('fondos/:id/cerrar')
  @Roles(...GESTION)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Cierra la caja. Si conserva efectivo exige `efectivo_devuelto`; con true registra la devolución y su espejo en la caja que la fondea.',
  })
  cerrarFondo(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CerrarFondoDto,
    @CurrentUser() c: AuthenticatedUser,
  ) {
    return this.caja.cerrarFondo(id, dto, c.userId, c.rol);
  }

  @Post('fondos/:id/reabrir')
  @Roles(...GESTION)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reabre una caja cerrada.' })
  reabrirFondo(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReabrirFondoDto,
    @CurrentUser() c: AuthenticatedUser,
  ) {
    return this.caja.reabrirFondo(id, dto, c.userId, c.rol);
  }

  @Post('fondos/:id/monto')
  @Roles(...GESTION)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Cambia el monto del fondo (de cuánto a cuánto). Con `entregado: true` registra la diferencia como movimiento aparte.',
  })
  cambiarMontoFondo(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CambiarMontoFondoDto,
    @CurrentUser() c: AuthenticatedUser,
  ) {
    return this.caja.cambiarMontoFondo(id, dto, c.userId, c.rol);
  }

  @Patch('fondos/:id')
  @Roles(...GESTION)
  @ApiOperation({ summary: 'Update fund (activo / moneda / notas)' })
  updateFondo(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateFondoDto,
    @CurrentUser() c: AuthenticatedUser,
  ) {
    return this.caja.updateFondo(id, dto, c.userId, c.rol);
  }

  @Post('fondos/:id/movimientos')
  @Roles(...GESTION)
  @ApiOperation({
    summary: 'Record a movement (reposición / reintegro / ajuste)',
  })
  createMovimiento(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateCajaMovimientoDto,
    @CurrentUser() c: AuthenticatedUser,
  ) {
    return this.caja.createMovimiento(id, dto, c.userId, c.rol);
  }

  // Excel de lo que repuso UNA reposición (24-sep-2026, pedido del
  // cliente: «al momento de reembolsar la caja de cada uno … un Excel
  // descargable con la información de lo que estoy reembolsando»).
  @Get('movimientos/:id/reposicion.xlsx')
  @Roles(...GESTION)
  @ApiOperation({
    summary:
      'Excel de lo que repuso una REPOSICIÓN: encabezado (responsable, caja, moneda, fondo, fecha, monto, autorizó, registró, notas, periodo) + gastos del libro entre la reposición anterior y ésta con totales y saldo antes/después. 409 MOVIMIENTO_NO_ES_REPOSICION si el movimiento es reintegro/ajuste.',
  })
  async reposicionXlsx(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() c: AuthenticatedUser,
  ): Promise<StreamableFile> {
    const { buffer, filename } = await this.caja.reposicionXlsx(id, c.rol);
    return new StreamableFile(buffer, {
      type: XLSX_MIME,
      disposition: dispositionXlsx(filename),
    });
  }

  @Patch('movimientos/:id')
  @Roles(...GESTION)
  @ApiOperation({
    summary:
      'Corrige un movimiento (fecha/monto/tipo/notas). El saldo es derivado: recalcula solo.',
  })
  updateMovimiento(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCajaMovimientoDto,
    @CurrentUser() c: AuthenticatedUser,
  ) {
    return this.caja.updateMovimiento(id, dto, c.userId, c.rol);
  }

  @Delete('movimientos/:id')
  @Roles(...GESTION)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Elimina un movimiento de caja (la UI confirma antes).',
  })
  removeMovimiento(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() c: AuthenticatedUser,
  ) {
    return this.caja.removeMovimiento(id, c.rol, c.userId);
  }
}
