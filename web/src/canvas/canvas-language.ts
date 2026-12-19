import { useSyncExternalStore } from 'react'

export const canvasLanguages = ['en', 'pt-BR', 'es', 'ar'] as const
export type CanvasLanguage = typeof canvasLanguages[number]
const key = 'scena.canvas.language'
const listeners = new Set<() => void>()
let memory: CanvasLanguage = 'en'

const pt: Record<string, string> = {
  'Canvas tools': 'Ferramentas do canvas', Select: 'Selecionar', 'Lasso selection': 'Seleção livre', Pan: 'Mover canvas', Freehand: 'Desenho livre', Eraser: 'Borracha', 'Draw to shape': 'Converter desenho em forma', 'Bucket fill': 'Preencher região', 'Laser pointer': 'Ponteiro laser', Rectangle: 'Retângulo', Ellipse: 'Elipse', Diamond: 'Losango', Frame: 'Quadro', Line: 'Linha', Arrow: 'Seta', 'Connect objects': 'Conectar objetos', Text: 'Texto', 'Sticky note': 'Nota adesiva', Comment: 'Comentar',
  'Draw tools': 'Ferramentas de desenho', 'Shapes tools': 'Formas', 'Connectors tools': 'Conectores', 'Text tools': 'Ferramentas de texto', Insert: 'Inserir', 'More tools': 'Mais ferramentas', Drawing: 'Desenho', 'Canvas content': 'Conteúdo', Generate: 'Gerar', Files: 'Arquivos', Tools: 'Ferramentas', Navigate: 'Navegação', View: 'Visualização',
  'Import drawing': 'Importar desenho', 'Export drawing': 'Exportar desenho', 'Drawing library': 'Biblioteca de formas', 'Mermaid diagram': 'Diagrama Mermaid', 'Data chart': 'Gráfico de dados', 'Web embed': 'Conteúdo web', 'Open object link': 'Abrir link do objeto', 'Copy link to object': 'Copiar link do objeto', 'Edit object link': 'Editar link do objeto', 'Copy style': 'Copiar estilo', 'Paste style': 'Colar estilo', 'Create node left': 'Criar nó à esquerda', 'Create node right': 'Criar nó à direita', 'Create node above': 'Criar nó acima', 'Create node below': 'Criar nó abaixo', 'Add slide': 'Adicionar slide', 'Select frame contents': 'Selecionar conteúdo do quadro', 'Remove contents from frame': 'Retirar conteúdo do quadro', 'Generate diagram with agent': 'Gerar diagrama com agente', 'Turn wireframe into HTML': 'Transformar wireframe em HTML', 'Add artifact': 'Adicionar artefato', 'Add image': 'Adicionar imagem', Undo: 'Desfazer', Redo: 'Refazer', 'Duplicate selection': 'Duplicar seleção', 'Delete selection': 'Excluir seleção', Group: 'Agrupar', Ungroup: 'Desagrupar', 'Frame selection': 'Enquadrar seleção', 'Rename frame': 'Renomear quadro', 'Select all': 'Selecionar tudo', 'Zoom to selection': 'Ajustar à seleção', 'Fit canvas': 'Ajustar canvas', 'Zoom in': 'Ampliar', 'Zoom out': 'Reduzir', Threads: 'Conversas', 'Comment on selection': 'Comentar seleção', 'Comment area': 'Comentar área', 'Keep tool selected': 'Manter ferramenta ativa', 'Pan with finger': 'Mover com o dedo', Style: 'Estilo', Arrange: 'Organizar', 'Command palette': 'Paleta de comandos', 'Keyboard shortcuts': 'Atalhos de teclado', 'Search canvas': 'Buscar no canvas', 'Canvas objects': 'Objetos do canvas', Minimap: 'Minimapa', 'Show grid': 'Exibir grade', 'Snap to grid': 'Ajustar à grade', 'Canvas preferences': 'Preferências do canvas', 'View mode': 'Modo de visualização', 'Zen mode': 'Modo zen', 'Zoom to 100%': 'Zoom de 100%', 'Zoom to 25%': 'Zoom de 25%', 'Zoom to 50%': 'Zoom de 50%', 'Zoom to 200%': 'Zoom de 200%', 'Zoom to 400%': 'Zoom de 400%', 'Zoom to 3000%': 'Zoom de 3000%', 'Lock or unlock selection': 'Bloquear ou desbloquear seleção', 'Flip horizontal': 'Espelhar horizontalmente', 'Flip vertical': 'Espelhar verticalmente', 'Send backward': 'Mover para trás', 'Bring forward': 'Mover para frente', 'Send to back': 'Enviar ao fundo', 'Bring to front': 'Trazer ao topo', 'Align left': 'Alinhar à esquerda', 'Align right': 'Alinhar à direita', 'Align top': 'Alinhar ao topo', 'Align bottom': 'Alinhar à base', 'Distribute horizontally': 'Distribuir horizontalmente', 'Distribute vertically': 'Distribuir verticalmente', 'Wrap or unwrap text': 'Envolver ou separar texto', 'Toggle automatic text sizing': 'Alternar tamanho automático do texto',
  'More selection actions': 'Mais ações da seleção', 'Canvas view options': 'Opções de visualização', 'Zoom presets': 'Níveis de zoom', 'Search commands': 'Buscar comandos', 'Search commands…': 'Buscar comandos…', 'No matching commands': 'Nenhum comando encontrado', 'Selection inspector': 'Propriedades da seleção', 'Inspector section': 'Seção de propriedades', 'Close inspector': 'Fechar propriedades', 'View controls': 'Controles de visualização', 'Language': 'Idioma', 'Keyboard layout': 'Layout de atalhos', 'Board background': 'Fundo do canvas', 'Canvas background': 'Fundo do canvas', 'Use theme background': 'Usar fundo do tema', 'Grid spacing': 'Espaçamento da grade', 'Snap step': 'Passo de ajuste', 'Align objects to edges': 'Alinhar pelas bordas', 'Align object centers': 'Alinhar pelos centros', 'Snap to equal gaps': 'Ajustar a intervalos iguais', 'Bind arrows to objects': 'Vincular setas a objetos', 'Marquee selection': 'Seleção retangular', Overlap: 'Sobreposição', Contain: 'Contém', 'Mouse wheel': 'Roda do mouse', Zoom: 'Zoom', 'Exit view mode': 'Sair do modo de visualização', 'Exit zen mode': 'Sair do modo zen', Close: 'Fechar',
  "Crop image": "Recortar imagem",
  "Copy HTML source": "Copiar código HTML",
  "Paste as plain text": "Colar como texto simples",
  "Next drawing style": "Estilo do próximo desenho",
  "Clear drawing": "Limpar desenho",
  "Expand tools": "Expandir ferramentas",
  "Collapse tools": "Recolher ferramentas",
  "Close tools": "Fechar ferramentas",
}
const es: Record<string, string> = {
  'Canvas tools': 'Herramientas del lienzo', Select: 'Seleccionar', 'Lasso selection': 'Selección libre', Pan: 'Desplazar', Freehand: 'Dibujo libre', Eraser: 'Borrador', 'Draw to shape': 'Convertir dibujo en forma', 'Bucket fill': 'Rellenar región', 'Laser pointer': 'Puntero láser', Rectangle: 'Rectángulo', Ellipse: 'Elipse', Diamond: 'Rombo', Frame: 'Marco', Line: 'Línea', Arrow: 'Flecha', 'Connect objects': 'Conectar objetos', Text: 'Texto', 'Sticky note': 'Nota adhesiva', Comment: 'Comentar', 'Draw tools': 'Dibujo', 'Shapes tools': 'Formas', 'Connectors tools': 'Conectores', 'Text tools': 'Texto', Insert: 'Insertar', 'More tools': 'Más herramientas', Drawing: 'Dibujo', 'Canvas content': 'Contenido', Generate: 'Generar', Files: 'Archivos', Tools: 'Herramientas', Navigate: 'Navegación', View: 'Vista', 'Import drawing': 'Importar dibujo', 'Export drawing': 'Exportar dibujo', 'Drawing library': 'Biblioteca de formas', 'Mermaid diagram': 'Diagrama Mermaid', 'Data chart': 'Gráfico de datos', 'Web embed': 'Contenido web', 'Open object link': 'Abrir enlace del objeto', 'Copy link to object': 'Copiar enlace del objeto', 'Edit object link': 'Editar enlace del objeto', 'Copy style': 'Copiar estilo', 'Paste style': 'Pegar estilo', 'Add slide': 'Añadir diapositiva', 'Add artifact': 'Añadir artefacto', 'Add image': 'Añadir imagen', Undo: 'Deshacer', Redo: 'Rehacer', 'Duplicate selection': 'Duplicar selección', 'Delete selection': 'Eliminar selección', Group: 'Agrupar', Ungroup: 'Desagrupar', 'Frame selection': 'Enmarcar selección', 'Rename frame': 'Renombrar marco', 'Select all': 'Seleccionar todo', 'Zoom to selection': 'Ajustar a selección', 'Fit canvas': 'Ajustar lienzo', 'Zoom in': 'Acercar', 'Zoom out': 'Alejar', Threads: 'Conversaciones', 'Comment on selection': 'Comentar selección', 'Comment area': 'Comentar área', 'Keep tool selected': 'Mantener herramienta activa', 'Pan with finger': 'Desplazar con el dedo', Style: 'Estilo', Arrange: 'Organizar', 'Command palette': 'Paleta de comandos', 'Keyboard shortcuts': 'Atajos de teclado', 'Search canvas': 'Buscar en lienzo', 'Canvas objects': 'Objetos del lienzo', Minimap: 'Minimapa', 'Show grid': 'Mostrar cuadrícula', 'Snap to grid': 'Ajustar a cuadrícula', 'Canvas preferences': 'Preferencias del lienzo', 'View mode': 'Modo de vista', 'Zen mode': 'Modo zen', 'More selection actions': 'Más acciones de selección', 'Canvas view options': 'Opciones de vista', 'Zoom presets': 'Niveles de zoom', 'Search commands': 'Buscar comandos', 'Search commands…': 'Buscar comandos…', 'No matching commands': 'No hay comandos', 'Selection inspector': 'Propiedades de selección', 'Close inspector': 'Cerrar propiedades', 'View controls': 'Controles de vista', Language: 'Idioma', 'Keyboard layout': 'Distribución de atajos', Close: 'Cerrar',
  "Crop image": "Recortar imagen",
  "Copy HTML source": "Copiar código HTML",
  "Paste as plain text": "Pegar como texto sin formato",
  "Create node left": "Crear nodo a la izquierda",
  "Create node right": "Crear nodo a la derecha",
  "Create node above": "Crear nodo arriba",
  "Create node below": "Crear nodo abajo",
  "Lock or unlock selection": "Bloquear o desbloquear selección",
  "Flip horizontal": "Voltear horizontalmente",
  "Flip vertical": "Voltear verticalmente",
  "Send backward": "Mover atrás",
  "Bring forward": "Mover adelante",
  "Send to back": "Enviar al fondo",
  "Bring to front": "Traer al frente",
  "Align left": "Alinear a la izquierda",
  "Align right": "Alinear a la derecha",
  "Align top": "Alinear arriba",
  "Align bottom": "Alinear abajo",
  "Distribute horizontally": "Distribuir horizontalmente",
  "Distribute vertically": "Distribuir verticalmente",
  "Wrap or unwrap text": "Ajustar o desajustar texto",
  "Toggle automatic text sizing": "Cambiar tamaño automático del texto",
  "Select frame contents": "Seleccionar contenido del marco",
  "Remove contents from frame": "Sacar contenido del marco",
  "Generate diagram with agent": "Generar diagrama con agente",
  "Turn wireframe into HTML": "Convertir wireframe a HTML",
  "Next drawing style": "Estilo del próximo dibujo",
  "Zoom to 25%": "Zoom al 25%",
  "Zoom to 50%": "Zoom al 50%",
  "Zoom to 100%": "Zoom al 100%",
  "Zoom to 200%": "Zoom al 200%",
  "Zoom to 400%": "Zoom al 400%",
  "Zoom to 3000%": "Zoom al 3000%",
  "Clear drawing": "Limpiar dibujo",
  "Align objects to edges": "Alinear a los bordes de objetos",
  "Align object centers": "Alinear a los centros",
  "Snap to equal gaps": "Ajustar a espacios iguales",
  "Bind arrows to objects": "Vincular flechas a objetos",
  "Grid spacing": "Espaciado de cuadrícula",
  "Snap step": "Intervalo de ajuste",
  "Board background": "Fondo del lienzo",
  "Canvas background": "Color de fondo",
  "Use theme background": "Usar fondo del tema",
  "Marquee selection": "Selección rectangular",
  "Overlap": "Superposición",
  "Contain": "Contención",
  "Mouse wheel": "Rueda del ratón",
  "Zoom": "Zoom",
  "Expand tools": "Expandir herramientas",
  "Collapse tools": "Contraer herramientas",
  "Close tools": "Cerrar herramientas",
  "Inspector section": "Sección de propiedades",
}
const ar: Record<string, string> = {
  'Canvas tools': 'أدوات اللوحة', Select: 'تحديد', 'Lasso selection': 'تحديد حر', Pan: 'تحريك اللوحة', Freehand: 'رسم حر', Eraser: 'ممحاة', 'Draw to shape': 'تحويل الرسم إلى شكل', 'Bucket fill': 'تعبئة المنطقة', 'Laser pointer': 'مؤشر ليزر', Rectangle: 'مستطيل', Ellipse: 'قطع ناقص', Diamond: 'معين', Frame: 'إطار', Line: 'خط', Arrow: 'سهم', 'Connect objects': 'ربط العناصر', Text: 'نص', 'Sticky note': 'ملاحظة لاصقة', Comment: 'تعليق', 'Draw tools': 'أدوات الرسم', 'Shapes tools': 'الأشكال', 'Connectors tools': 'الموصلات', 'Text tools': 'أدوات النص', Insert: 'إدراج', 'More tools': 'المزيد من الأدوات', Drawing: 'رسم', 'Canvas content': 'محتوى اللوحة', Generate: 'إنشاء', Files: 'الملفات', Tools: 'الأدوات', Navigate: 'التنقل', View: 'عرض', 'Import drawing': 'استيراد رسم', 'Export drawing': 'تصدير رسم', 'Drawing library': 'مكتبة الأشكال', 'Mermaid diagram': 'مخطط Mermaid', 'Data chart': 'مخطط بيانات', 'Web embed': 'تضمين ويب', 'Add slide': 'إضافة شريحة', 'Add artifact': 'إضافة مستند', 'Add image': 'إضافة صورة', Undo: 'تراجع', Redo: 'إعادة', 'Duplicate selection': 'تكرار التحديد', 'Delete selection': 'حذف التحديد', Group: 'تجميع', Ungroup: 'فك التجميع', 'Frame selection': 'إحاطة التحديد', 'Select all': 'تحديد الكل', 'Zoom to selection': 'تكبير التحديد', 'Fit canvas': 'ملاءمة اللوحة', 'Zoom in': 'تكبير', 'Zoom out': 'تصغير', Threads: 'المحادثات', 'Comment on selection': 'تعليق على التحديد', 'Comment area': 'تعليق على منطقة', 'Keep tool selected': 'إبقاء الأداة محددة', 'Pan with finger': 'التحريك بالإصبع', Style: 'النمط', Arrange: 'ترتيب', 'Command palette': 'لوحة الأوامر', 'Keyboard shortcuts': 'اختصارات لوحة المفاتيح', 'Search canvas': 'بحث في اللوحة', 'Canvas objects': 'عناصر اللوحة', Minimap: 'خريطة مصغرة', 'Show grid': 'إظهار الشبكة', 'Snap to grid': 'محاذاة للشبكة', 'Canvas preferences': 'تفضيلات اللوحة', 'View mode': 'وضع العرض', 'Zen mode': 'وضع التركيز', 'More selection actions': 'المزيد من إجراءات التحديد', 'Canvas view options': 'خيارات العرض', 'Zoom presets': 'مستويات التكبير', 'Search commands': 'بحث عن أوامر', 'Search commands…': 'بحث عن أوامر…', 'No matching commands': 'لا توجد أوامر مطابقة', 'Selection inspector': 'خصائص التحديد', 'Close inspector': 'إغلاق الخصائص', 'View controls': 'عناصر التحكم بالعرض', Language: 'اللغة', 'Keyboard layout': 'تخطيط الاختصارات', Close: 'إغلاق',
  "Crop image": "اقتصاص الصورة",
  "Open object link": "فتح رابط العنصر",
  "Copy link to object": "نسخ رابط العنصر",
  "Edit object link": "تحرير رابط العنصر",
  "Copy HTML source": "نسخ مصدر HTML",
  "Copy style": "نسخ النمط",
  "Paste as plain text": "لصق كنص عادي",
  "Paste style": "لصق النمط",
  "Create node left": "إنشاء عقدة يسارًا",
  "Create node right": "إنشاء عقدة يمينًا",
  "Create node above": "إنشاء عقدة أعلى",
  "Create node below": "إنشاء عقدة أسفل",
  "Lock or unlock selection": "قفل التحديد أو إلغاء قفله",
  "Flip horizontal": "قلب أفقي",
  "Flip vertical": "قلب رأسي",
  "Send backward": "إرسال للخلف",
  "Bring forward": "تقديم للأمام",
  "Send to back": "إرسال إلى الخلفية",
  "Bring to front": "إحضار إلى المقدمة",
  "Align left": "محاذاة إلى اليسار",
  "Align right": "محاذاة إلى اليمين",
  "Align top": "محاذاة إلى الأعلى",
  "Align bottom": "محاذاة إلى الأسفل",
  "Distribute horizontally": "توزيع أفقي",
  "Distribute vertically": "توزيع رأسي",
  "Wrap or unwrap text": "تبديل التفاف النص",
  "Toggle automatic text sizing": "تبديل الحجم التلقائي للنص",
  "Select frame contents": "تحديد محتوى الإطار",
  "Remove contents from frame": "إخراج المحتوى من الإطار",
  "Generate diagram with agent": "إنشاء مخطط باستخدام الوكيل",
  "Turn wireframe into HTML": "تحويل المخطط إلى HTML",
  "Rename frame": "إعادة تسمية الإطار",
  "Next drawing style": "نمط الرسم التالي",
  "Zoom to 25%": "تكبير إلى 25%",
  "Zoom to 50%": "تكبير إلى 50%",
  "Zoom to 100%": "تكبير إلى 100%",
  "Zoom to 200%": "تكبير إلى 200%",
  "Zoom to 400%": "تكبير إلى 400%",
  "Zoom to 3000%": "تكبير إلى 3000%",
  "Clear drawing": "مسح الرسم",
  "Align objects to edges": "محاذاة إلى حواف العناصر",
  "Align object centers": "محاذاة مراكز العناصر",
  "Snap to equal gaps": "ضبط المسافات المتساوية",
  "Bind arrows to objects": "ربط الأسهم بالعناصر",
  "Grid spacing": "تباعد الشبكة",
  "Snap step": "خطوة المحاذاة",
  "Board background": "خلفية اللوحة",
  "Canvas background": "لون الخلفية",
  "Use theme background": "استخدام خلفية السمة",
  "Marquee selection": "تحديد مستطيل",
  "Overlap": "تداخل",
  "Contain": "احتواء",
  "Mouse wheel": "عجلة الفأرة",
  "Zoom": "تكبير",
  "Expand tools": "توسيع الأدوات",
  "Collapse tools": "طي الأدوات",
  "Close tools": "إغلاق الأدوات",
  "Inspector section": "قسم الخصائص",
}
const dictionaries: Partial<Record<CanvasLanguage, Record<string, string>>> = { 'pt-BR': pt, es, ar }
function current(): CanvasLanguage {
  try { const value = localStorage.getItem(key); if (canvasLanguages.some(item => item === value)) return value as CanvasLanguage } catch { /* Session preference. */ }
  return memory
}
function subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } }
export function setCanvasLanguage(locale: CanvasLanguage) {
  memory = locale
  try { localStorage.setItem(key, locale) } catch { /* Use session value. */ }
  for (const listener of listeners) listener()
}
export function translate(locale: CanvasLanguage, label: string) { return dictionaries[locale]?.[label] ?? label }
export function useCanvasLanguage() {
  const locale = useSyncExternalStore(subscribe, current, () => 'en' as CanvasLanguage)
  return { locale, dir: locale === 'ar' ? 'rtl' as const : 'ltr' as const, t: (label: string) => translate(locale, label) }
}
