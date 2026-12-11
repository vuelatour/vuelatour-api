// Cableado HTTP de la VISTA EN PANTALLA del balance de la tienda «Air Shop»
// (11-dic-2026, API 0.0.161, invariante 154): `GET
// /v1/inventory/tienda/balance/libro` lleva los MISMOS roles y los MISMOS
// parámetros que la descarga `tienda/balance.xlsx` (quien no puede bajar el
// Excel tampoco lo ve en pantalla) y devuelve tal cual lo que arma el
// service. El service se stubbea (su payload se prueba en
// tienda-balance.service.spec).
jest.mock('./inventory.service', () => ({ InventoryService: class {} }));
jest.mock('./compras.service', () => ({ ComprasService: class {} }));
jest.mock('./inventario-masivo.service', () => ({
  InventarioMasivoService: class {},
}));
jest.mock('./tienda-balance.service', () => ({
  TiendaBalanceService: class {},
}));

import { ValidationPipe, VersioningType } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { NextFunction, Request, Response } from 'express';
import request from 'supertest';
import { ROLES_KEY } from '../../common/decorators/roles.decorator';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Rol } from '../../common/types/auth.types';
import { InventoryController } from './inventory.controller';
import { InventoryService } from './inventory.service';
import { ComprasService } from './compras.service';
import { InventarioMasivoService } from './inventario-masivo.service';
import { TiendaBalanceService } from './tienda-balance.service';

type Servidor = Parameters<typeof request>[0];
const RUTA = '/v1/inventory/tienda/balance/libro';
const RESPUESTA = {
  libro: {
    version: 1,
    titulo: 'Balance Air Shop',
    archivo: 'balance-air-shop.xlsx',
    generado: '2026-12-11T15:00:00.000Z',
    ancho_columna_default: 8.43,
    alto_fila_default: 15,
    estilos: [],
    hojas: [],
  },
  desde: '2026-11-01',
  hasta: '2026-11-30',
  archivo: 'balance-air-shop.xlsx',
};

const proto = InventoryController.prototype as unknown as Record<
  string,
  object
>;

describe('InventoryController — vista en pantalla del balance de la tienda', () => {
  it('la vista en pantalla exige los MISMOS roles que la descarga del Excel', () => {
    const rolesDe = (metodo: string) =>
      Reflect.getMetadata(ROLES_KEY, proto[metodo]) as Rol[] | undefined;
    const delExcel = rolesDe('tiendaBalanceXlsx');
    expect(delExcel).toEqual([Rol.ADMIN, Rol.COORDINADOR]);
    expect(rolesDe('tiendaBalanceLibro')).toEqual(delExcel);
  });

  describe('por HTTP', () => {
    let app: INestApplication;
    let rol: Rol = Rol.ADMIN;
    const tienda = { balanceLibro: jest.fn() };
    const http = (): Servidor => app.getHttpServer() as Servidor;

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({
        controllers: [InventoryController],
        providers: [
          { provide: InventoryService, useValue: {} },
          { provide: ComprasService, useValue: {} },
          { provide: InventarioMasivoService, useValue: {} },
          { provide: TiendaBalanceService, useValue: tienda },
        ],
      }).compile();
      app = moduleRef.createNestApplication();
      app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
      app.useGlobalPipes(
        new ValidationPipe({
          whitelist: true,
          transform: true,
          forbidNonWhitelisted: true,
          transformOptions: { enableImplicitConversion: true },
        }),
      );
      app.useGlobalFilters(new AllExceptionsFilter());
      app.use((req: Request, _res: Response, next: NextFunction) => {
        (req as unknown as { user: unknown }).user = {
          userId: 'c691cc8b-3034-4f04-a383-d0b25c1971ec',
          nombre: 'Oficina',
          rol,
        };
        next();
      });
      app.useGlobalGuards(new RolesGuard(new Reflector()));
      await app.init();
    });

    afterAll(async () => {
      await app.close();
    });

    beforeEach(() => {
      rol = Rol.ADMIN;
      jest.clearAllMocks();
      tienda.balanceLibro.mockResolvedValue(RESPUESTA);
    });

    it('llega al service con el periodo y responde el libro tal cual', async () => {
      const r = await request(http())
        .get(RUTA)
        .query({ desde: '2026-11-01', hasta: '2026-11-30' })
        .expect(200);
      expect(tienda.balanceLibro).toHaveBeenCalledTimes(1);
      expect(tienda.balanceLibro).toHaveBeenCalledWith({
        desde: '2026-11-01',
        hasta: '2026-11-30',
      });
      expect(r.body).toEqual(RESPUESTA);
    });

    it('sin periodo también llega (todo el historial)', async () => {
      await request(http()).get(RUTA).expect(200);
      expect(tienda.balanceLibro).toHaveBeenCalledWith({});
    });

    it('ADMIN, COORDINADOR y Dirección sí; el resto 403 sin llegar al service', async () => {
      for (const r of [Rol.ADMIN, Rol.COORDINADOR, Rol.DIRECCION]) {
        rol = r;
        await request(http()).get(RUTA).expect(200);
      }
      expect(tienda.balanceLibro).toHaveBeenCalledTimes(3);
      jest.clearAllMocks();
      for (const r of [
        Rol.ANALISTA,
        Rol.FACTURACION,
        Rol.PILOTO,
        Rol.MECANICO,
        Rol.SOCIO,
      ]) {
        rol = r;
        await request(http()).get(RUTA).expect(403);
      }
      expect(tienda.balanceLibro).not.toHaveBeenCalled();
    });

    it('fecha mal escrita o parámetro de más ⇒ 400 sin llegar al service', async () => {
      await request(http())
        .get(RUTA)
        .query({ desde: '01/11/2026' })
        .expect(400);
      await request(http()).get(RUTA).query({ vista: 'excel' }).expect(400);
      expect(tienda.balanceLibro).not.toHaveBeenCalled();
    });
  });
});
