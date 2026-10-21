import { MaterialSource, MoodleElement, ModuleType } from './materials';

/**
 * Copia del aula «Fundamentos de Ingeniería Biomédica» del Moodle institucional (curso 6975), tomada
 * de la página guardada en MOODLE-ESTILO/ que se analizó en la semana 7: 36 elementos con sus nombres,
 * secciones, tipo de actividad y formato tal como aparecen allí, errores de escritura incluidos.
 *
 * Reemplaza la lectura por servicios web (core_course_get_contents) mientras la plataforma no tenga
 * acceso al Moodle institucional. Solo trae lo que se ve en el aula: no el contenido de los archivos.
 */
const COURSE = { ref: '6975', name: 'Fundamentos de Ingeniería Biomédica' };
const MOODLE = 'https://virtual.ucaldas.edu.co';

// [cmid, sección, nombre de la sección, tipo de actividad, formato del archivo, nombre]
const ELEMENTS: [number, number, string, ModuleType, string | null, string][] =
  [
    [142419, 0, 'General', 'forum', null, 'Foro de Presentación'],
    [142420, 0, 'General', 'forum', null, 'Foro de inquietudes'],
    [142421, 0, 'General', 'forum', null, 'Foro de Novedades'],
    [142423, 1, 'Ingeniería Tema 1', 'resource', 'pdf', 'Programa'],
    [
      155842,
      1,
      'Ingeniería Tema 1',
      'resource',
      'pdf',
      'Presentación # 1 Fundamentos de Ingeniería Biomédica',
    ],
    [
      155930,
      2,
      'Ingeniería Tema 2',
      'resource',
      'pptx',
      'Presentación Fisiología y Anatomía',
    ],
    [149425, 3, 'Ingeniería Tema 3', 'resource', 'pptx', 'Sistema Nervioso'],
    [149426, 4, 'Topic 3', 'resource', 'pptx', 'Sistema óseo'],
    [145923, 4, 'Topic 3', 'assign', null, 'Actividad práctica vendajes'],
    [
      142425,
      4,
      'Topic 3',
      'assign',
      null,
      'Actividad 1.0 Video - 101 COSAS sobre TU CUERPO Que No Conoces',
    ],
    [161444, 4, 'Topic 3', 'assign', null, 'Taller - Viernes 27 de Marzo'],
    [153801, 4, 'Topic 3', 'assign', null, 'Entrega Actividad Lavado de Manos'],
    [
      152690,
      5,
      'INGENIERÍA TEMA 5',
      'resource',
      'pptx',
      'Sistema Respiratorio',
    ],
    [153102, 5, 'INGENIERÍA TEMA 5', 'resource', 'pptx', 'Sisitema Digestivo'],
    [153103, 5, 'INGENIERÍA TEMA 5', 'resource', 'pptx', 'Sisitema Linfático'],
    [
      153358,
      5,
      'INGENIERÍA TEMA 5',
      'resource',
      'pptx',
      'Sistema Cardiovascular',
    ],
    [162483, 6, 'INGENIERÍA TEMA 11', 'assign', null, 'Informe ECG'],
    [
      142439,
      7,
      'INGENIERÍA TEMA 6',
      'assign',
      null,
      'Actividad 1.0 Club de revista',
    ],
    [
      145373,
      7,
      'INGENIERÍA TEMA 6',
      'resource',
      'pptx',
      'Material para hacer conferencias',
    ],
    [
      156613,
      8,
      'INGENIERÍA TEMA 8',
      'resource',
      'pptx',
      'Presentación Sistema Endocrino',
    ],
    [156614, 8, 'INGENIERÍA TEMA 8', 'resource', 'pptx', 'Sistema Muscular'],
    [156615, 8, 'INGENIERÍA TEMA 8', 'resource', 'pptx', 'Sistema Urinario'],
    [
      156690,
      9,
      'INGENIERÍA TEMA 9',
      'resource',
      'pptx',
      'Sistema Tegumentario',
    ],
    [156691, 9, 'INGENIERÍA TEMA 9', 'resource', 'pptx', 'Sistema Reproductor'],
    [156692, 9, 'INGENIERÍA TEMA 9', 'url', null, 'Enfermedades de la Piel'],
    [154392, 10, 'INGENIERÍA TEMA 10', 'assign', null, 'Parcial # 1'],
    [
      154627,
      11,
      'INGENIERÍA TEMA 12',
      'resource',
      'pdf',
      'Presentación Microorganismos',
    ],
    [
      157929,
      11,
      'INGENIERÍA TEMA 12',
      'resource',
      'pptx',
      'Presentación residuos',
    ],
    [158330, 11, 'INGENIERÍA TEMA 12', 'assign', null, 'Actividad residuos'],
    [
      154674,
      12,
      'INGENIERÍA TEMA 13',
      'resource',
      'pptx',
      'instalaciones electricas',
    ],
    [
      154673,
      12,
      'INGENIERÍA TEMA 13',
      'resource',
      'pptx',
      'REDES HOSPITALARIAS',
    ],
    [
      157899,
      12,
      'INGENIERÍA TEMA 13',
      'resource',
      'pptx',
      'Simulación clínica Parte # 1',
    ],
    [
      157900,
      12,
      'INGENIERÍA TEMA 13',
      'resource',
      'pptx',
      'Simulación clínica Parte # 2',
    ],
    [158042, 12, 'INGENIERÍA TEMA 13', 'resource', 'pdf', 'Disrupción Clínica'],
    [158043, 12, 'INGENIERÍA TEMA 13', 'resource', 'pdf', 'Interoperabilidad'],
    [
      158045,
      12,
      'INGENIERÍA TEMA 13',
      'resource',
      'pptx',
      'Composición corporal',
    ],
  ];

export class MoodleSnapshotSource implements MaterialSource {
  async read(): Promise<{
    courseRef: string;
    courseName: string;
    elements: MoodleElement[];
  }> {
    return {
      courseRef: COURSE.ref,
      courseName: COURSE.name,
      elements: ELEMENTS.map(
        ([cmid, section, sectionName, moduleType, format, name], index) => ({
          cmid,
          section,
          sectionName,
          position: index + 1,
          moduleType,
          format,
          name,
          url: `${MOODLE}/mod/${moduleType}/view.php?id=${cmid}`,
        }),
      ),
    };
  }
}
