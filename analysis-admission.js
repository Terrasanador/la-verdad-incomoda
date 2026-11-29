// Protección sin almacenamiento externo: límites por instancia, no globales entre regiones.
import { createHash } from "node:crypto";
export function createAdmissionGuard({now=()=>Date.now(),windowMs=300000,perClient=10,total=50,maxActive=8,maxClientActive=2,maxClients=2000}={}) {
  const clients=new Map(), pending=new Set();
  let global={start:now(),used:0},active=0;
  return function admit(client, fingerprint, weight=1) {
    const t=now();
    if(t-global.start>=windowMs) global={start:t,used:0};
    for(const [key,state] of clients) if(t-state.start>=windowMs&&state.active===0) clients.delete(key);
    const reject=(seconds,message)=>({ok:false,retryAfter:Math.max(1,Math.ceil(seconds)),message});
    if(pending.has(fingerprint)) return reject(30,"Esta consulta ya está en proceso. Espera antes de volver a enviarla.");
    if(active>=maxActive) return reject(30,"El verificador está ocupado. Intenta nuevamente en unos segundos.");
    let state=clients.get(client);
    if(!state){if(clients.size>=maxClients)return reject(60,"El verificador está ocupado. Intenta más tarde.");state={start:t,used:0,active:0};clients.set(client,state);}
    if(t-state.start>=windowMs){state.start=t;state.used=0;}
    if(state.active>=maxClientActive)return reject(30,"Hay consultas en curso desde esta conexión. Espera antes de enviar otra.");
    if(state.used+weight>perClient)return reject((windowMs-t+state.start)/1000,"Límite temporal de consultas alcanzado. Intenta más tarde.");
    if(global.used+weight>total)return reject((windowMs-t+global.start)/1000,"Capacidad temporal del verificador alcanzada. Intenta más tarde.");
    state.used+=weight;global.used+=weight;state.active++;active++;pending.add(fingerprint);
    let released=false;
    return {ok:true,release(){if(released)return;released=true;state.active--;active--;pending.delete(fingerprint);}};
  }
}
const admit = createAdmissionGuard();
export function admitAnalysis(req) {
  const raw = req.headers?.["x-vercel-forwarded-for"];
  const client = typeof raw === "string" && raw ? raw.split(",")[0].trim().slice(0,128) : req.socket?.remoteAddress || "unknown";
  const body = req.body || {};
  const fingerprint = createHash("sha256").update(client).update("\\0").update(JSON.stringify(body)).digest("hex");
  return admit(client, fingerprint, body.mode === "profundo" ? 2 : 1);
}
