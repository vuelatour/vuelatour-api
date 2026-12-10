import {
  CATEGORIAS_GASTO_TIENDA,
  COLUMNA_UNIDAD_NEGOCIO,
  NOMBRE_TIENDA,
  TIENDA_LLEVA_SU_BALANCE,
  UNIDADES_NEGOCIO,
  UNIDAD_TIENDA,
  UNIDAD_VUELATOUR,
  categoriaPermitidaEnTienda,
  esGastoDeTienda,
  esUnidadNegocio,
  motivoNoEsDeTienda,
} from './unidad-negocio.util';
import { CATEGORIAS_GASTO_EMPRESA } from './categoria-gasto.util';

/**
 * UNIDAD DE NEGOCIO (10-dic-2026, invariante 153): la tienda «Air Shop» es
 * otro negocio. Estos valores son los MISMOS de la BD (CHECK
 * `gasto_unidad_negocio_chk` de la migración 20261210000001): cambiarlos
 * aquí sin migración rompe cada lectura que filtra por unidad.
 */
describe('unidad de negocio', () => {
  it('los valores y la columna son los de la migración', () => {
    expect(COLUMNA_UNIDAD_NEGOCIO).toBe('unidad_negocio');
    expect(UNIDAD_VUELATOUR).toBe('VUELATOUR');
    expect(UNIDAD_TIENDA).toBe('TIENDA');
    expect([...UNIDADES_NEGOCIO]).toEqual(['VUELATOUR', 'TIENDA']);
    expect(NOMBRE_TIENDA).toBe('Air Shop');
  });

  it('la tienda lleva su propio balance (interruptor encendido)', () => {
    expect(TIENDA_LLEVA_SU_BALANCE).toBe(true);
  });

  it('esUnidadNegocio solo acepta las dos unidades', () => {
    expect(esUnidadNegocio('VUELATOUR')).toBe(true);
    expect(esUnidadNegocio('TIENDA')).toBe(true);
    expect(esUnidadNegocio('tienda')).toBe(false);
    expect(esUnidadNegocio(null)).toBe(false);
    expect(esUnidadNegocio(undefined)).toBe(false);
  });

  it('esGastoDeTienda: sin la columna (fila vieja en memoria) NO es de la tienda', () => {
    expect(esGastoDeTienda({ unidad_negocio: 'TIENDA' })).toBe(true);
    expect(esGastoDeTienda({ unidad_negocio: 'VUELATOUR' })).toBe(false);
    expect(esGastoDeTienda({ unidad_negocio: null })).toBe(false);
    expect(esGastoDeTienda({})).toBe(false);
  });

  it('las categorías de la tienda dejan fuera lo que otro libro reparte sin mirar el avión', () => {
    expect([...CATEGORIAS_GASTO_TIENDA]).toEqual([
      'REFACCION',
      'PAQUETERIA',
      'SERVICIOS',
      'OPERACIONES',
      'OTRO',
    ]);
    for (const c of [
      'FIJO',
      'NOMINA',
      'GAS',
      'TUAS',
      'PERMISO',
      'PERSONAL_DUENO',
    ]) {
      expect(categoriaPermitidaEnTienda(c)).toBe(false);
    }
    // FIJO se prorratea entre la flota y NOMINA vive en su módulo: aunque
    // son «de empresa», jamás se capturan como gasto de la tienda.
    expect(CATEGORIAS_GASTO_EMPRESA.has('FIJO')).toBe(true);
    expect(categoriaPermitidaEnTienda(null)).toBe(false);
  });
});

describe('motivoNoEsDeTienda', () => {
  const suelto = {
    categoria: 'OTRO',
    aeronave_id: null,
    vuelo_id: null,
    escala_id: null,
    inventario_movimiento_id: null,
    medio_pago: 'TARJETA_CORP',
  };

  it('un gasto suelto con categoría de la tienda se puede', () => {
    expect(motivoNoEsDeTienda(suelto)).toBeNull();
    expect(
      motivoNoEsDeTienda({ ...suelto, categoria: 'REFACCION' }),
    ).toBeNull();
  });

  it('el cargo de bodega al avión es la VENTA de la tienda: no se mueve', () => {
    expect(
      motivoNoEsDeTienda({
        ...suelto,
        categoria: 'REFACCION',
        medio_pago: 'BODEGA',
        aeronave_id: 'a1',
        inventario_movimiento_id: 'm1',
      })?.code,
    ).toBe('GASTO_ES_CARGO_DE_BODEGA');
    // Aunque no trajera la liga: el medio BODEGA basta.
    expect(motivoNoEsDeTienda({ ...suelto, medio_pago: 'BODEGA' })?.code).toBe(
      'GASTO_ES_CARGO_DE_BODEGA',
    );
  });

  it('con avión, vuelo o tramo es de VuelaTour', () => {
    for (const llave of ['aeronave_id', 'vuelo_id', 'escala_id'] as const) {
      const m = motivoNoEsDeTienda({ ...suelto, [llave]: 'x' });
      expect(m?.code).toBe('GASTO_CON_AVION');
      expect(m?.message).toContain('Air Shop');
    }
  });

  it('una categoría que no es de la tienda rebota con las que sí', () => {
    const m = motivoNoEsDeTienda({ ...suelto, categoria: 'FIJO' });
    expect(m?.code).toBe('CATEGORIA_NO_ES_DE_TIENDA');
    expect(m?.message).toBe(
      'Esa categoría no se usa en Air Shop. Usa Refacción, Paquetería, Servicios, Operaciones u Otro.',
    );
  });
});
