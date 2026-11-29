import assert from "node:assert/strict";
import test from "node:test";
import {createAdmissionGuard} from "./analysis-admission.js";
test("bloquea duplicados, concurrencia y exceso, y recupera capacidad",()=>{let time=0;const admit=createAdmissionGuard({now:()=>time,perClient:3,total:10,maxActive:2});const a=admit("a","x",2);assert.ok(a.ok);assert.equal(admit("a","x").ok,false);const b=admit("a","y");assert.ok(b.ok);assert.equal(admit("b","z").ok,false);a.release();a.release();b.release();assert.equal(admit("a","new").ok,false);time=300001;assert.ok(admit("a","new").ok);});
test("cuota total independiente de la conexión",()=>{const admit=createAdmissionGuard({total:2});const a=admit("a","x",2);a.release();assert.equal(admit("b","y").ok,false);});
