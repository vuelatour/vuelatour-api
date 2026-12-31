// Cableado HTTP REAL de la veda «caja propia = solo consulta» (28-dic-2026,
// invariante 157): la regla se decide con QUIÉN pregunta, así que el
// controller tiene que pasar `c.userId` (además del rol) al servicio en cada
// ruta, y el 403 debe llegar con su `code`. El servicio se stubbea: su lógica
// vive en caja-chica.service.caja-propia.spec.ts. Lo mismo vale para la regla
// del 30-dic-2026 (invariante 158): una caja que fondea otra solo la mueven
// quien la fondea y Dirección.
import {
  ForbiddenException,
  ValidationPipe,
  VersioningType,
} from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { NextFunction, Request, Response } from 'express';
import request from 'supertest';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import {
  CODIGO_CAJA_AJENA_SOLO_CONSULTA,
  CODIGO_CAJA_FONDEADA_SOLO_CONSULTA,
  CODIGO_CAJA_PROPIA_SOLO_CONSULTA,
  MENSAJE_CAJA_PROPIA_SOLO_CONSULTA,
  mensajeCajaAjenaSoloConsulta,
  mensajeCajaFondeadaSoloConsulta,
} from '../../common/roles.util';
import { Rol } from '../../common/types/auth.types';
import { CajaChicaController } from './caja-chica.controller';
import { CajaChicaService } from './caja-chica.service';

const MOV = 'aaaaaaaa-0000-4000-8000-0000000000c1';
const FONDO = 'aaaaaaaa-0000-4000-8000-0000000000f1';
const PERSONA = 'aaaaaaaa-0000-4000-8000-0000000000a1';
const ACTOR = 'u-actor';

type Servidor = Parameters<typeof request>[0];

describe('CajaChicaController — quién pregunta viaja al servicio', () => {
  let app: INestApplication;
  const svc = {
    listFondos: jest.fn(),
    getFondoDetail: jest.fn(),
    createFondo: jest.fn(),
    updateFondo: jest.fn(),
    cambiarMontoFondo: jest.fn(),
    cerrarFondo: jest.fn(),
    reabrirFondo: jest.fn(),
    createMovimiento: jest.fn(),
    updateMovimiento: jest.fn(),
    removeMovimiento: jest.fn(),
  };
  const http = (): Servidor => app.getHttpServer() as Servidor;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [CajaChicaController],
      providers: [{ provide: CajaChicaService, useValue: svc }],
    }).compile();
    app = moduleRef.createNestApplication();
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );
    app.useGlobalFilters(new AllExceptionsFilter());
    app.use((req: Request, _res: Response, next: NextFunction) => {
      (req as unknown as { user: unknown }).user = {
        userId: ACTOR,
        rol: Rol.ADMIN,
      };
      next();
    });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    for (const f of Object.values(svc)) {
      f.mockReset();
      f.mockResolvedValue({ ok: true });
    }
  });

  it('las LECTURAS llevan rol y persona (de ahí sale `caja_propia_solo_consulta`)', async () => {
    await request(http()).get('/v1/caja-chica/fondos').expect(200);
    expect(svc.listFondos).toHaveBeenCalledWith(
      expect.anything(),
      Rol.ADMIN,
      ACTOR,
    );
    await request(http()).get(`/v1/caja-chica/fondos/${FONDO}`).expect(200);
    expect(svc.getFondoDetail).toHaveBeenCalledWith(FONDO, Rol.ADMIN, ACTOR);
  });

  it('TODA escritura lleva a la persona y su rol', async () => {
    await request(http())
      .post('/v1/caja-chica/fondos')
      .send({ usuario_id: PERSONA, monto_fondo: 1000 });
    expect(svc.createFondo).toHaveBeenCalledWith(
      expect.objectContaining({ usuario_id: PERSONA }),
      ACTOR,
      Rol.ADMIN,
    );

    await request(http())
      .patch(`/v1/caja-chica/fondos/${FONDO}`)
      .send({ notas: 'x' });
    expect(svc.updateFondo).toHaveBeenCalledWith(
      FONDO,
      expect.objectContaining({ notas: 'x' }),
      ACTOR,
      Rol.ADMIN,
    );

    await request(http())
      .post(`/v1/caja-chica/fondos/${FONDO}/monto`)
      .send({ monto_fondo: 2000 });
    expect(svc.cambiarMontoFondo).toHaveBeenCalledWith(
      FONDO,
      expect.objectContaining({ monto_fondo: 2000 }),
      ACTOR,
      Rol.ADMIN,
    );

    await request(http())
      .post(`/v1/caja-chica/fondos/${FONDO}/cerrar`)
      .send({});
    expect(svc.cerrarFondo).toHaveBeenCalledWith(
      FONDO,
      expect.anything(),
      ACTOR,
      Rol.ADMIN,
    );

    await request(http())
      .post(`/v1/caja-chica/fondos/${FONDO}/reabrir`)
      .send({});
    expect(svc.reabrirFondo).toHaveBeenCalledWith(
      FONDO,
      expect.anything(),
      ACTOR,
      Rol.ADMIN,
    );

    await request(http())
      .post(`/v1/caja-chica/fondos/${FONDO}/movimientos`)
      .send({ tipo: 'REPOSICION', monto: 500 });
    expect(svc.createMovimiento).toHaveBeenCalledWith(
      FONDO,
      expect.objectContaining({ tipo: 'REPOSICION', monto: 500 }),
      ACTOR,
      Rol.ADMIN,
    );

    await request(http())
      .patch(`/v1/caja-chica/movimientos/${MOV}`)
      .send({ notas: 'x' });
    expect(svc.updateMovimiento).toHaveBeenCalledWith(
      MOV,
      expect.objectContaining({ notas: 'x' }),
      ACTOR,
      Rol.ADMIN,
    );

    // El DELETE no llevaba a la persona: sin ella la veda no podría saber
    // que el movimiento es de la caja de quien lo borra.
    await request(http()).delete(`/v1/caja-chica/movimientos/${MOV}`);
    expect(svc.removeMovimiento).toHaveBeenCalledWith(MOV, Rol.ADMIN, ACTOR);
  });

  it('el 403 CAJA_PROPIA_SOLO_CONSULTA llega con su code y su mensaje', async () => {
    svc.createMovimiento.mockRejectedValue(
      new ForbiddenException({
        message: MENSAJE_CAJA_PROPIA_SOLO_CONSULTA,
        error: CODIGO_CAJA_PROPIA_SOLO_CONSULTA,
      }),
    );
    const res = await request(http())
      .post(`/v1/caja-chica/fondos/${FONDO}/movimientos`)
      .send({ tipo: 'REPOSICION', monto: 500 });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({
      code: CODIGO_CAJA_PROPIA_SOLO_CONSULTA,
      message: MENSAJE_CAJA_PROPIA_SOLO_CONSULTA,
    });
  });

  it('el 403 CAJA_FONDEADA_SOLO_CONSULTA llega con su code y dice quién sí la mueve', async () => {
    const mensaje = mensajeCajaFondeadaSoloConsulta('Encargada de caja');
    svc.cambiarMontoFondo.mockRejectedValue(
      new ForbiddenException({
        message: mensaje,
        error: CODIGO_CAJA_FONDEADA_SOLO_CONSULTA,
      }),
    );
    const res = await request(http())
      .post(`/v1/caja-chica/fondos/${FONDO}/monto`)
      .send({ monto_fondo: 2000 });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({
      code: CODIGO_CAJA_FONDEADA_SOLO_CONSULTA,
      message: mensaje,
    });
    expect(mensaje).toContain('Encargada de caja');
  });

  it('el 403 CAJA_AJENA_SOLO_CONSULTA llega con su code y dice de quién es la caja', async () => {
    const mensaje = mensajeCajaAjenaSoloConsulta('Encargada de caja', true);
    svc.createMovimiento.mockRejectedValue(
      new ForbiddenException({
        message: mensaje,
        error: CODIGO_CAJA_AJENA_SOLO_CONSULTA,
      }),
    );
    const res = await request(http())
      .post(`/v1/caja-chica/fondos/${FONDO}/movimientos`)
      .send({ tipo: 'REPOSICION', monto: 500, fecha: '2026-12-30' });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({
      code: CODIGO_CAJA_AJENA_SOLO_CONSULTA,
      message: mensaje,
    });
    expect(mensaje).toContain('Encargada de caja');
  });
});
