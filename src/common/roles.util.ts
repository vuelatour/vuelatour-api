import { Rol } from './types/auth.types';

/**
 * ROLES «DIRECCIÓN» Y «ADMINISTRACIÓN» (6-nov-2026, API 0.0.126, invariante
 * 122). Pedido del dueño: «un nuevo rol que sea Super usuario o Dirección …
 * se le dará a Ale Canales y Pablo Canales; los demás que están de ADMIN
 * sean de Administración».
 *
 *  - DIRECCION pasa CUALQUIER `@Roles` (RolesGuard): es el superconjunto de
 *    todo lo que podía ADMIN. Las listas de las rutas no necesitan nombrarlo;
 *    las comprobaciones INLINE (`c.rol === Rol.ADMIN`) usan
 *    `esAdminODireccion` o incluyen `Rol.DIRECCION` en la lista que se
 *    consulta con `.includes`.
 *  - ADMIN = «Administración» (la oficina). Conserva todo salvo lo SOLO DE
 *    DIRECCIÓN: Estadísticas (finanzas, gastos y tarjetas), la pantalla de
 *    Ingresos, Nómina y Gastos personales (categorías NOMINA y
 *    PERSONAL_DUENO), Reparto de utilidades y Pagos a socios; en el
 *    expediente del avión ve solo los GASTOS (ni cobrado ni utilidad); ni ve
 *    ni toca la caja chica de Dirección; ni da el rol de Dirección ni edita a
 *    un usuario de Dirección.
 *  - Reportes y Conciliación siguen como estaban para Administración
 *    (decisión del dueño: «de momento pueden ver todo de aquí»).
 *  - NÓMINA Y GASTOS PERSONALES POR PERSONA (12-nov-2026, invariantes 132 y
 *    133): Dirección puede abrirle el módulo de Nómina y/o el de Gastos
 *    personales a alguien de Administración desde Configuración («Acceso a
 *    Nómina», «Acceso a Gastos personales»). Dos listas independientes.
 *    Reglas más abajo.
 *
 * PURO (sin Nest): `roles.util.spec.ts` congela la matriz.
 */

type RolLike = Rol | string | null | undefined;

export function esDireccion(rol: RolLike): boolean {
  return rol === Rol.DIRECCION;
}

/** Administración = el rol ADMIN (el código no cambia; cambia su alcance). */
export function esAdministracion(rol: RolLike): boolean {
  return rol === Rol.ADMIN;
}

/** Lo que antes se escribía `rol === Rol.ADMIN`: Administración o Dirección. */
export function esAdminODireccion(rol: RolLike): boolean {
  return rol === Rol.ADMIN || rol === Rol.DIRECCION;
}

/**
 * Destinatarios de un aviso POR ROL: lo que recibe Administración lo recibe
 * también Dirección (Ale y Pablo eran ADMIN y no deben dejar de enterarse).
 */
export function rolesDestinatarios(rol: Rol): Rol[] {
  return rol === Rol.ADMIN ? [Rol.ADMIN, Rol.DIRECCION] : [rol];
}

// ===== Nómina y gastos personales: solo Dirección =====

/** Categorías cuyos módulos (Nómina, Gastos personales) son solo de Dirección. */
export const CATEGORIAS_SOLO_DIRECCION: readonly string[] = [
  'NOMINA',
  'PERSONAL_DUENO',
];

export function categoriaSoloDireccion(
  categoria: string | null | undefined,
): boolean {
  return categoria != null && CATEGORIAS_SOLO_DIRECCION.includes(categoria);
}

/**
 * ¿El rol tiene VEDADA la categoría? Solo Administración (ADMIN); los demás
 * roles conservan sus listas de siempre (COORDINADOR y FACTURACION siguen
 * llevando la nómina si así lo deciden).
 */
export function rolVedaCategoria(
  rol: RolLike,
  categoria: string | null | undefined,
): boolean {
  return esAdministracion(rol) && categoriaSoloDireccion(categoria);
}

export const CODIGO_CATEGORIA_SOLO_DIRECCION = 'CATEGORIA_SOLO_DIRECCION';
export const MENSAJE_CATEGORIA_SOLO_DIRECCION =
  'La nómina y los gastos personales los lleva Dirección.';

// ===== Acceso POR PERSONA a Nómina y a Gastos personales =====
// (12-nov-2026: invariante 132, Nómina; invariante 133, Gastos personales)
//
// Pedidos de Dirección, el mismo día y sobre Configuración: «poder habilitar
// o deshabilitar a algunos usuarios el módulo de nómina … le acaban de
// autorizar el acceso a Mary, pero no sé si es para siempre o temporal, mejor
// poder controlarlo desde configuración» y, con esa tarjeta ya en uso, «y
// venga otro para gastos personales». Dirección elige en Configuración a
// quién de ADMINISTRACIÓN le abre cada módulo. Son DOS listas independientes
// (`acceso_nomina` y `acceso_gastos_personales`, `ConfiguracionService`):
// tener un acceso NO da el otro. Lo demás de la invariante 122 no se mueve:
// Estadísticas, Ingresos, Reparto y Pagos a socios siguen siendo solo de
// Dirección.

export const CATEGORIA_NOMINA = 'NOMINA';
export const CATEGORIA_GASTOS_PERSONALES = 'PERSONAL_DUENO';

/**
 * Las categorías que Dirección puede abrirle POR PERSONA a alguien de
 * Administración, cada una con SU lista. Una categoría «solo de Dirección»
 * que no esté aquí no se abre con ningún acceso.
 */
export const CATEGORIAS_CON_ACCESO_POR_PERSONA = [
  CATEGORIA_NOMINA,
  CATEGORIA_GASTOS_PERSONALES,
] as const;

export type CategoriaConAccesoPorPersona =
  (typeof CATEGORIAS_CON_ACCESO_POR_PERSONA)[number];

export function categoriaAdmiteAccesoPorPersona(
  categoria: string | null | undefined,
): categoria is CategoriaConAccesoPorPersona {
  return (CATEGORIAS_CON_ACCESO_POR_PERSONA as readonly string[]).includes(
    categoria ?? '',
  );
}

/**
 * Roles que entran al módulo de Nómina POR SU ROL (los de siempre; espejo de
 * `ROLES_NOMINA` del panel). Administración NO está: de ella entra solo quien
 * Dirección ponga en la lista.
 */
export const ROLES_NOMINA_POR_ROL: readonly Rol[] = [
  Rol.DIRECCION,
  Rol.COORDINADOR,
  Rol.FACTURACION,
];

/**
 * Roles que entran al módulo de Gastos personales POR SU ROL (espejo de
 * `ROLES_GASTOS_PERSONALES` del panel): Dirección y la coordinación que los
 * captura. Facturación nunca tuvo ese módulo. Administración NO está: de
 * ella entra solo quien Dirección ponga en la lista.
 */
export const ROLES_GASTOS_PERSONALES_POR_ROL: readonly Rol[] = [
  Rol.DIRECCION,
  Rol.COORDINADOR,
];

const ROLES_POR_ROL_DE_MODULO: Record<
  CategoriaConAccesoPorPersona,
  readonly Rol[]
> = {
  NOMINA: ROLES_NOMINA_POR_ROL,
  PERSONAL_DUENO: ROLES_GASTOS_PERSONALES_POR_ROL,
};

/** ¿El rol entra al módulo de esa categoría POR SU ROL (sin lista)? */
export function rolEntraAModulo(
  categoria: CategoriaConAccesoPorPersona,
  rol: RolLike,
): boolean {
  return (ROLES_POR_ROL_DE_MODULO[categoria] as readonly string[]).includes(
    rol ?? '',
  );
}

export function rolEntraANomina(rol: RolLike): boolean {
  return rolEntraAModulo(CATEGORIA_NOMINA, rol);
}

export function rolEntraAGastosPersonales(rol: RolLike): boolean {
  return rolEntraAModulo(CATEGORIA_GASTOS_PERSONALES, rol);
}

/** A quién se le puede DAR un acceso por persona: solo a Administración. */
export function rolAdmiteAccesoPorPersona(rol: RolLike): boolean {
  return esAdministracion(rol);
}

/**
 * ¿Entra al módulo de esa categoría? Por su rol, o Administración con el
 * acceso que le dio Dirección (`enLista` = está en la lista de ESE módulo).
 * Un id en la lista con otro rol (piloto, socio…) NO entra: la lista solo
 * abre la puerta que la invariante 122 le cerró a Administración.
 */
export function entraAModulo(
  categoria: CategoriaConAccesoPorPersona,
  rol: RolLike,
  enLista: boolean,
): boolean {
  return (
    rolEntraAModulo(categoria, rol) ||
    (rolAdmiteAccesoPorPersona(rol) && enLista)
  );
}

/** Lo que publica `/me.permisos.nomina`. */
export function entraANomina(rol: RolLike, enLista: boolean): boolean {
  return entraAModulo(CATEGORIA_NOMINA, rol, enLista);
}

/** Lo que publica `/me.permisos.gastos_personales`. */
export function entraAGastosPersonales(
  rol: RolLike,
  enLista: boolean,
): boolean {
  return entraAModulo(CATEGORIA_GASTOS_PERSONALES, rol, enLista);
}

/**
 * ¿La categoría le queda VEDADA a este usuario? Igual que `rolVedaCategoria`
 * salvo que alguien de Administración tenga el acceso por persona de ESA
 * categoría: cada una tiene su lista, así que el acceso a Nómina no abre los
 * gastos personales ni al revés. `tieneAcceso(categoria)` se consulta SOLO
 * cuando hace falta (Administración + una categoría con acceso por persona):
 * ninguna otra petición paga esa lectura. Quien lo implemente DEBE contestar
 * con la lista de la categoría que recibe.
 */
export async function categoriaVedadaAUsuario(
  rol: RolLike,
  categoria: string | null | undefined,
  tieneAcceso: (categoria: CategoriaConAccesoPorPersona) => Promise<boolean>,
): Promise<boolean> {
  if (!rolVedaCategoria(rol, categoria)) return false;
  if (!categoriaAdmiteAccesoPorPersona(categoria)) return true;
  return !(await tieneAcceso(categoria));
}

/** A Administración SIN el acceso: se le dice a quién pedírselo y dónde. */
export const MENSAJE_NOMINA_SIN_ACCESO =
  'La nómina la lleva Dirección. Si te toca llevarla, pídele a Dirección que te dé acceso en Configuración («Acceso a Nómina»).';
export const MENSAJE_GASTOS_PERSONALES_SIN_ACCESO =
  'Los gastos personales los lleva Dirección. Si te toca llevarlos, pídele a Dirección que te dé acceso en Configuración («Acceso a Gastos personales»).';

/** Texto del 403 `CATEGORIA_SOLO_DIRECCION` según la categoría vedada. */
export function mensajeCategoriaVedada(
  categoria: string | null | undefined,
): string {
  if (categoria === CATEGORIA_NOMINA) return MENSAJE_NOMINA_SIN_ACCESO;
  if (categoria === CATEGORIA_GASTOS_PERSONALES) {
    return MENSAJE_GASTOS_PERSONALES_SIN_ACCESO;
  }
  return MENSAJE_CATEGORIA_SOLO_DIRECCION;
}

export const CODIGO_SOLO_DIRECCION_ACCESO_NOMINA =
  'SOLO_DIRECCION_ACCESO_NOMINA';
export const MENSAJE_SOLO_DIRECCION_ACCESO_NOMINA =
  'Solo Dirección puede cambiar quién entra a Nómina.';
export const CODIGO_SOLO_DIRECCION_ACCESO_GASTOS_PERSONALES =
  'SOLO_DIRECCION_ACCESO_GASTOS_PERSONALES';
export const MENSAJE_SOLO_DIRECCION_ACCESO_GASTOS_PERSONALES =
  'Solo Dirección puede cambiar quién entra a Gastos personales.';

// ===== Caja chica de Dirección =====

/** Lo mínimo de un fondo para saber de quién es (`FONDO_COLS` trae al dueño). */
export interface FondoConDueno {
  usuario?: { rol?: string | null } | null;
}

export function fondoEsDeDireccion(
  fondo: FondoConDueno | null | undefined,
): boolean {
  return esDireccion(fondo?.usuario?.rol);
}

/** ¿El rol ve (y toca) este fondo? Administración no ve el de Dirección. */
export function rolVeFondo(
  rol: RolLike,
  fondo: FondoConDueno | null | undefined,
): boolean {
  return !(esAdministracion(rol) && fondoEsDeDireccion(fondo));
}

export const CODIGO_CAJA_SOLO_DIRECCION = 'CAJA_SOLO_DIRECCION';
export const MENSAJE_CAJA_SOLO_DIRECCION =
  'La caja chica de Dirección solo la ve Dirección.';

// ===== Caja chica PROPIA fondeada por otra: solo consulta =====
// (28-dic-2026, API 0.0.164, invariante 157)
//
// Pedido de la caja madre: «que en su perfil de caja no puedan ellos mover,
// solo que vean su fondo y sus totales, pero desde el mío mover nada más».
// Quien abre SU caja, y esa caja la fondea otra (`fondo_origen_id`), la
// consulta pero no la mueve: reposiciones, cambios de fondo, cierre,
// reapertura, vínculo y correcciones los hace quien se la fondea. Dirección
// no tiene la veda. Una caja sin madre (la caja madre misma) sigue siendo de
// su dueño: esa la cuida la invariante 159, más abajo.

/** Lo mínimo de un fondo para saber si es la caja PROPIA fondeada por otra. */
export interface FondoConOrigen {
  usuario_id?: string | null;
  fondo_origen_id?: string | null;
}

/**
 * ¿Este actor tiene la caja en SOLO CONSULTA? Es SU caja y la fondea otra.
 * Sin actor o sin dueño conocidos no se afirma nada (false): la veda nunca
 * nace de un dato que falta.
 */
export function cajaPropiaSoloConsulta(
  actorId: string | null | undefined,
  actorRol: RolLike,
  fondo: FondoConOrigen | null | undefined,
): boolean {
  if (!actorId || !fondo?.usuario_id) return false;
  if (esDireccion(actorRol)) return false;
  return fondo.usuario_id === actorId && fondo.fondo_origen_id != null;
}

export const CODIGO_CAJA_PROPIA_SOLO_CONSULTA = 'CAJA_PROPIA_SOLO_CONSULTA';
export const MENSAJE_CAJA_PROPIA_SOLO_CONSULTA =
  'Esta caja es tuya y la fondea otra caja: tú solo la consultas. Las reposiciones, los cambios de fondo, el vínculo y las correcciones los hace quien te la fondea.';

// ===== Caja FONDEADA por otra: la mueven quien la fondea y Dirección =====
// (30-dic-2026, API 0.0.165, invariante 158)
//
// Decisión de Dirección sobre la regla anterior: «restringe para que solo la
// caja madre y dirección muevan». Una caja que fondea otra (`fondo_origen_id`)
// la mueven SOLO el dueño de la caja que la fondea y Dirección; el resto de
// la oficina la consulta. La caja propia fondeada (arriba) es el caso
// particular de esta regla y conserva su código y su texto. Una caja que
// nadie fondea (la caja madre misma) no entra aquí: es la invariante 159.

/**
 * ¿Este actor tiene en SOLO CONSULTA una caja que fondea otra, por no ser
 * quien la fondea ni Dirección? `madreUsuarioId` = dueño de la caja madre;
 * null/undefined = no hay a quién reconocer como quien la fondea, y entonces
 * solo Dirección la mueve (con `null` sirve además para preguntar «¿hace
 * falta leer a la madre?»). Sin persona o sin rol conocidos no se afirma
 * nada: el controller pasa los dos en cada ruta.
 */
export function cajaFondeadaSoloConsulta(
  actorId: string | null | undefined,
  actorRol: RolLike,
  fondo: FondoConOrigen | null | undefined,
  madreUsuarioId: string | null | undefined,
): boolean {
  if (!fondo || fondo.fondo_origen_id == null) return false;
  if (!actorId || !actorRol) return false;
  if (esDireccion(actorRol)) return false;
  return madreUsuarioId !== actorId;
}

/**
 * ¿Quien pregunta NO mueve esta caja? Las tres reglas juntas (la propia
 * fondeada, la fondeada por una caja que no es la suya y la que nadie fondea
 * y es de otra persona), con el dueño de la madre ya leído.
 */
export function cajaSoloConsulta(
  actorId: string | null | undefined,
  actorRol: RolLike,
  fondo: FondoConOrigen | null | undefined,
  madreUsuarioId: string | null | undefined,
): boolean {
  return (
    cajaPropiaSoloConsulta(actorId, actorRol, fondo) ||
    cajaAjenaSoloConsulta(actorId, actorRol, fondo) ||
    cajaFondeadaSoloConsulta(actorId, actorRol, fondo, madreUsuarioId)
  );
}

export const CODIGO_CAJA_FONDEADA_SOLO_CONSULTA = 'CAJA_FONDEADA_SOLO_CONSULTA';

/** Texto del 403: nombra a quien la fondea cuando se sabe. */
export function mensajeCajaFondeadaSoloConsulta(
  nombreMadre?: string | null,
): string {
  const nombre = typeof nombreMadre === 'string' ? nombreMadre.trim() : '';
  return nombre
    ? `Esta caja la fondea la caja de ${nombre}: solo ${nombre} y Dirección la mueven. Tú solo la consultas.`
    : 'Esta caja la fondea otra caja: solo quien la fondea y Dirección la mueven. Tú solo la consultas.';
}

// ===== Caja que NADIE fondea: la mueven su dueño y Dirección =====
// (30-dic-2026, API 0.0.166, invariante 159)
//
// Decisión de Dirección que cierra la regla anterior: «sí, restringe también
// la caja madre y las cajas sin madre». Una caja sin `fondo_origen_id` (la
// caja madre misma, o una caja suelta) la mueven SOLO la persona dueña de esa
// caja y Dirección; el resto de la oficina la consulta. Con las tres reglas,
// toda caja tiene una sola persona que la mueve además de Dirección: quien la
// fondea si alguien la fondea, y si no, su dueño.

/**
 * ¿Este actor tiene en SOLO CONSULTA una caja que nadie fondea, por no ser
 * su dueño ni Dirección? Sin dueño conocido no hay a quién reconocer y solo
 * Dirección la mueve (mismo criterio que la caja madre que no se pudo leer).
 * Sin persona o sin rol conocidos no se afirma nada: el controller pasa los
 * dos en cada ruta y una llamada interna no lleva la veda.
 */
export function cajaAjenaSoloConsulta(
  actorId: string | null | undefined,
  actorRol: RolLike,
  fondo: FondoConOrigen | null | undefined,
): boolean {
  if (!fondo || fondo.fondo_origen_id != null) return false;
  if (!actorId || !actorRol) return false;
  if (esDireccion(actorRol)) return false;
  return fondo.usuario_id !== actorId;
}

export const CODIGO_CAJA_AJENA_SOLO_CONSULTA = 'CAJA_AJENA_SOLO_CONSULTA';

/**
 * ¿Un rol puede mover cajas chicas? Espejo de GESTION del controller de caja
 * chica (ADMIN y FACTURACION) más Dirección, que pasa todo `@Roles`. Solo
 * redacta el texto del 403: el permiso lo da el guard.
 */
export function rolMueveCajas(rol: RolLike): boolean {
  return esDireccion(rol) || rol === Rol.ADMIN || rol === Rol.FACTURACION;
}

/**
 * Texto del 403: nombra al dueño cuando se sabe, y solo dice que él la mueve
 * si su rol mueve cajas (la caja suelta de un piloto la mueve solo Dirección).
 */
export function mensajeCajaAjenaSoloConsulta(
  nombreDueno?: string | null,
  duenoLaMueve = false,
): string {
  const nombre = typeof nombreDueno === 'string' ? nombreDueno.trim() : '';
  if (!nombre) {
    return 'Esta caja es de otra persona y ninguna caja la fondea: solo quien la tiene a su nombre y Dirección la mueven. Tú solo la consultas.';
  }
  return duenoLaMueve
    ? `Esta caja es de ${nombre} y ninguna caja la fondea: solo ${nombre} y Dirección la mueven. Tú solo la consultas.`
    : `Esta caja es de ${nombre} y ninguna caja la fondea: solo Dirección la mueve. Tú solo la consultas.`;
}

// Colgar una caja de otra también mueve la caja DESTINO (su cuenta cambia y,
// con el retroactivo, recibe los espejos de lo ya repuesto): un vínculo nuevo
// solo lo pone quien mueve esa caja destino, o Dirección (API 0.0.167).

export const CODIGO_CAJA_DESTINO_SOLO_CONSULTA = 'CAJA_DESTINO_SOLO_CONSULTA';

/** Texto del 403 al querer fondear una caja desde otra que el actor no mueve. */
export function mensajeCajaDestinoSoloConsulta(
  nombreDueno?: string | null,
): string {
  const nombre = typeof nombreDueno === 'string' ? nombreDueno.trim() : '';
  return nombre
    ? `Para fondear esta caja desde la caja de ${nombre} hay que poder mover la caja de ${nombre}, y tú solo la consultas. Pídeselo a quien la mueve o a Dirección.`
    : 'Para fondear esta caja desde otra hay que poder mover esa otra caja, y tú solo la consultas. Pídeselo a quien la mueve o a Dirección.';
}

// ===== Usuarios =====

/** Solo Dirección da (o quita) el rol de Dirección. */
export function actorPuedeAsignarRol(
  actorRol: RolLike,
  rolDestino: RolLike,
): boolean {
  return !esDireccion(rolDestino) || esDireccion(actorRol);
}

/** Solo Dirección edita, desactiva o cambia la contraseña de alguien de Dirección. */
export function actorPuedeTocarUsuario(
  actorRol: RolLike,
  usuario: { rol?: string | null } | null | undefined,
): boolean {
  return !esDireccion(usuario?.rol) || esDireccion(actorRol);
}

export const CODIGO_SOLO_DIRECCION_USUARIOS = 'SOLO_DIRECCION_EDITA_DIRECCION';
export const MENSAJE_SOLO_DIRECCION_ASIGNA =
  'Solo Dirección puede dar el rol de Dirección.';
export const MENSAJE_SOLO_DIRECCION_EDITA =
  'Ese usuario es de Dirección: solo Dirección lo edita.';

// ===== Dinero del avión (expediente) =====

export interface FinanzasMoneda {
  moneda: string;
  ingresos: number;
  gastos: number;
  utilidad: number;
}

/** Misma fila con lo cobrado y la utilidad en `null` cuando el rol no los ve. */
export interface FinanzasMonedaPorRol {
  moneda: string;
  gastos: number;
  ingresos: number | null;
  utilidad: number | null;
}

/**
 * Administración ve solo los GASTOS del avión (pedido del dueño: «no deben
 * ver la utilidad del avión ni lo cobrado, solo los gastos»); los demás roles
 * que llegan a `/aircraft/:id/metrics` reciben todo.
 */
export function finanzasParaRol(
  finanzas: readonly FinanzasMoneda[],
  rol: RolLike,
): FinanzasMonedaPorRol[] {
  if (!esAdministracion(rol)) return finanzas.map((f) => ({ ...f }));
  return finanzas.map((f) => ({
    moneda: f.moneda,
    gastos: f.gastos,
    ingresos: null,
    utilidad: null,
  }));
}
