import {
  esDocumentoSeguro,
  fechaDiaMesAnio,
  razonPolizaVencida,
} from './poliza-vencida.util';

/**
 * 3-dic-2026 (API 0.0.156) · caso real del XA-VGV: la póliza de la tarjeta
 * «Seguros» venció el 25/10/2026 y el documento «Seguro» de «Permisos y
 * licencias» ya decía 24/10/2027. El semáforo decía «Póliza de seguro
 * vencida (2026-10-25)» sin decir dónde.
 */
describe('razón «póliza de seguro vencida» del semáforo', () => {
  it('caso XA-VGV: el documento ya está vigente ⇒ dice que falta la póliza y dónde', () => {
    expect(
      razonPolizaVencida({
        vigenteHasta: '2026-10-25',
        hoy: '2026-11-30',
        documentoSeguroVence: '2027-10-24',
      }),
    ).toBe(
      'Póliza de seguro vencida el 25/10/2026 en la tarjeta «Seguros». En «Permisos y licencias» el Seguro ya vence el 24/10/2027: falta actualizar la vigencia de la póliza en «Seguros»',
    );
  });

  it('sin documento (o no se pudo leer): solo dice dónde se corrige', () => {
    const base =
      'Póliza de seguro vencida el 25/10/2026: actualiza su vigencia en la tarjeta «Seguros» del avión';
    expect(
      razonPolizaVencida({ vigenteHasta: '2026-10-25', hoy: '2026-11-30' }),
    ).toBe(base);
    expect(
      razonPolizaVencida({
        vigenteHasta: '2026-10-25',
        hoy: '2026-11-30',
        documentoSeguroVence: null,
      }),
    ).toBe(base);
  });

  it('un documento TAMBIÉN vencido, o que no pasa de la póliza, no se cita', () => {
    const base =
      'Póliza de seguro vencida el 25/10/2026: actualiza su vigencia en la tarjeta «Seguros» del avión';
    // Vencido los dos: no hay nada vigente que citar.
    expect(
      razonPolizaVencida({
        vigenteHasta: '2026-10-25',
        hoy: '2026-11-30',
        documentoSeguroVence: '2026-10-25',
      }),
    ).toBe(base);
    expect(
      razonPolizaVencida({
        vigenteHasta: '2026-10-25',
        hoy: '2026-11-30',
        documentoSeguroVence: '2026-11-15',
      }),
    ).toBe(base);
    // Vence HOY: sigue vigente (misma regla que la póliza: vencida si < hoy).
    expect(
      razonPolizaVencida({
        vigenteHasta: '2026-10-25',
        hoy: '2026-11-30',
        documentoSeguroVence: '2026-11-30',
      }),
    ).toContain('el Seguro ya vence el 30/11/2026');
  });

  it('la fecha va DD/MM/AAAA; lo que no es una fecha se deja tal cual', () => {
    expect(fechaDiaMesAnio('2026-10-25')).toBe('25/10/2026');
    expect(fechaDiaMesAnio('2027-03-18T00:00:00+00:00')).toBe('18/03/2027');
    expect(fechaDiaMesAnio('sin fecha')).toBe('sin fecha');
  });

  it('esDocumentoSeguro: el seguro del avión, no cualquier trámite que mencione la póliza', () => {
    for (const n of [
      'Seguro',
      ' seguro ',
      'SEGURO DE LA AERONAVE',
      'Póliza de seguro',
      'poliza de seguro 2027',
    ]) {
      expect([n, esDocumentoSeguro(n)]).toEqual([n, true]);
    }
    for (const n of [
      'VoBo 2 Prima poliza AFAC',
      'Seguridad operacional',
      'Certificado de Matricula',
      '',
      null,
      undefined,
      7,
    ]) {
      expect([n, esDocumentoSeguro(n)]).toEqual([n, false]);
    }
  });
});
