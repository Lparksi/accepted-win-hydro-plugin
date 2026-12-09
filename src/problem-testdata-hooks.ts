type Fields = Record<string,unknown>;
export const problemTestdataRoute = 'acceptedwin_problem_testdata';
export const problemTestdataPath = '/p/:pid/acceptedwin-testdata';
export type NativeProblemEvent = 'handler/after/ProblemCreate#get' | 'handler/after/ProblemCreate#post'
  | 'handler/after/ProblemDetail#get' | 'handler/after/ProblemEdit#get' | 'handler/after/ProblemFiles#get';
export interface NativeProblemPage {
  args:Fields;
  request?:{body?:unknown;json?:boolean};
  session:{acceptedWinCsrf?:string};
  pdoc?:unknown;
  tdoc?:unknown;
  user:{_id:number;hasPerm?(perm:bigint):boolean};
  domain:{_id:string};
  response:{body:Fields;template:string;redirect:string;status?:number;addHeader?(name:string,value:string):void};
  url(route:string, params?:Fields):string;
}
interface NativeProblemPorts<P extends NativeProblemPage> {
  createPerm:bigint;
  active(page:P):Promise<boolean>;
  resolveCreatedPid(page:P,pid:string|number):Promise<number|null>;
  panel(page:P,pid:string|number):Promise<object|null>;
  csrf(page:P):string;
  on(name:NativeProblemEvent,apply:(page:P)=>Promise<void>):void;
}
const object=(v:unknown):Fields|undefined=>v&&typeof v==='object'&&!Array.isArray(v)?v as Fields:undefined;
const pid=(v:unknown):v is string|number => typeof v==='number'
  ? Number.isSafeInteger(v)&&v>0 : typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(v);
const plainPage=(p:NativeProblemPage)=>!p.tdoc&&!p.response.body?.tdoc&&!p.args.tid&&!p.args.pjax&&!p.request?.json;
const noStore=(p:NativeProblemPage)=>p.response.addHeader?.('Cache-Control','private, no-store');

export function registerNativeProblemTestdata<P extends NativeProblemPage>(ports:NativeProblemPorts<P>) {
  const canCreate=(page:P)=>Boolean(ports.createPerm&&page.user.hasPerm?.(ports.createPerm));
  const guarded=(fn:(page:P)=>Promise<void>)=>async(page:P)=>{
    try { await fn(page); } catch { /* Preserve Hydro's own forms and navigation if the plug-in is unavailable. */ }
  };
  ports.on('handler/after/ProblemCreate#get',guarded(async page=>{
    if(page.response.template!=='problem_edit.html'||page.response.body?.page_name!=='problem_create'
      ||!plainPage(page)||!canCreate(page)||!await ports.active(page))return;
    page.response.body.awProblemCreateCsrf=ports.csrf(page);
    noStore(page);
    page.response.template='acceptedwin_problem_create_native.html';
  }));
  ports.on('handler/after/ProblemCreate#post',guarded(async page=>{
    const body=object(page.request?.body);
    if(body?.acceptedWinGenerateAfterCreate!=='1'||typeof body.acceptedWinCsrf!=='string'||!plainPage(page)||!canCreate(page))return;
    // The session token must already exist; validation must not create one.
    if(!page.session?.acceptedWinCsrf||page.session.acceptedWinCsrf!==body.acceptedWinCsrf||!await ports.active(page))return;
    const actualPid=page.response.body?.pid;
    if(!pid(actualPid)||(page.response.status??200)>=400
      ||page.response.redirect!==page.url('problem_files',{pid:actualPid}))return;
    // Display the saved problem and a confirmable form; no task or charge happens here.
    const docId=await ports.resolveCreatedPid(page,actualPid);
    if(docId!==null&&pid(docId))page.response.redirect=page.url(problemTestdataRoute,{pid:docId});
  }));
  const native=[
    ['handler/after/ProblemDetail#get','problem_detail.html','acceptedwin_problem_detail_native.html'],
    ['handler/after/ProblemEdit#get','problem_edit.html','acceptedwin_problem_edit_native.html'],
    ['handler/after/ProblemFiles#get','problem_files.html','acceptedwin_problem_files_native.html'],
  ] as const;
  for(const [event,original,wrapper] of native)ports.on(event,guarded(async page=>{
    if(page.response.template!==original||!plainPage(page)||!await ports.active(page))return;
    const problem=object(page.pdoc??page.response.body?.pdoc);
    if(!problem||problem.reference||problem.domainId!==page.domain._id||typeof problem.docId!=='number'||!pid(problem.docId))return;
    const routePid=problem.docId;
    if(event==='handler/after/ProblemDetail#get'){
      page.response.body.awProblemTestdataLink=page.url(problemTestdataRoute,{pid:routePid});
    }else{
      const panel=await ports.panel(page,routePid);
      if(!panel)return;
      page.response.body.awProblemTestdata=panel;
    }
    noStore(page);
    page.response.body.page_name ??= original.slice(0,-5);
    page.response.template=wrapper;
  }));
}
