/** Real native authority + real mutually authenticated peer streams; synthetic data only. */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { createServer } from "node:net";
import { connect } from "node:tls";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { TextChatApplication } from "../src/application/use-cases/chat/text-chat.js";
import { textChatMessage, TEXT_CHAT, type TextChatMessage } from "../src/domain/text-chat.js";
import { PinnedTlsTextTransport, certificateSha256, TEXT_TRANSPORT_LIMITS, type TextPeerCredential, type TrustedTextPeer } from "../src/infra/chat/pinned-tls-text-transport.js";
import { NativeApplicationAuthority } from "../src/infra/security/native-application-authority.js";
import { parseRuntimeBootstrap } from "@artgod/shared/security/runtime-bootstrap";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";

const root = fileURLToPath(new URL("../../", import.meta.url));
const outputRoot = path.join(root, "tmp/text-chat-security");
await fs.mkdir(outputRoot, {recursive:true});
const run = await fs.mkdtemp(path.join(outputRoot, "run-"));
const binary = path.join(root, "tmp/runtime-authority/target/debug/examples/text_chat_fixture");
const child = spawn(binary, [path.join(run, "identity")], {stdio:["pipe","pipe","pipe"]});
let stderr = "";
child.stderr.on("data", chunk => { stderr += chunk.toString(); });
const lines = createInterface({input:child.stdout});
const ready: unknown[] = [];
const waiting: ((value: any) => void)[] = [];
lines.on("line", line => { const value:unknown=JSON.parse(line); const resolve=waiting.shift(); if(resolve) resolve(value); else ready.push(value); });
async function next(): Promise<any> {
    return timeout(ready.length ? Promise.resolve(ready.shift()) : new Promise(resolve => waiting.push(resolve)), "native fixture response");
}
async function command(command: string): Promise<void> { child.stdin.write(JSON.stringify({command})+"\n"); await next(); }
function timeout<T>(promise:Promise<T>, label:string):Promise<T> {
    return new Promise((resolve,reject) => {
        const timer=setTimeout(()=>reject(new Error(`${label} timed out`)),10_000);
        promise.then(value=>{clearTimeout(timer);resolve(value);}, error=>{clearTimeout(timer);reject(error);});
    });
}
type Peer = {caPem:string; server:TextPeerCredential & {serverName:string}; client:TextPeerCredential; wrongClient:TextPeerCredential};
function peerOptions(id:string, peer:Peer, port:number):TrustedTextPeer {
    return {id, host:"127.0.0.1", port, serverName:peer.server.serverName, caPem:peer.caPem,
        serverCertificateSha256:certificateSha256(peer.server.certificatePem), clientCertificateSha256:certificateSha256(peer.client.certificatePem)};
}
async function reservePort():Promise<number> {
    const server=createServer(); server.listen(0,"127.0.0.1"); await once(server,"listening");
    const port=(server.address() as {port:number}).port;
    await new Promise<void>(resolve=>server.close(()=>resolve())); return port;
}
function frame(value:unknown):Buffer {
    const payload=Buffer.from(JSON.stringify(value)); const header=Buffer.alloc(4); header.writeUInt32BE(payload.length); return Buffer.concat([header,payload]);
}
async function rejectedPeer(server:Peer, port:number, client:TextPeerCredential | undefined, bytes:Buffer):Promise<boolean> {
    return timeout(new Promise(resolve=>{
        let received=false;
        let forcedTimeout=false;
        const socket=connect({host:"127.0.0.1",port,servername:server.server.serverName,ca:server.caPem,
            ...(client?{cert:client.certificatePem,key:client.privateKeyPem}:{}),rejectUnauthorized:true,minVersion:"TLSv1.3",maxVersion:"TLSv1.3"});
        socket.once("secureConnect",()=>socket.write(bytes));
        socket.on("data",()=>{received=true;socket.destroy();});
        socket.on("error",()=>{});
        socket.once("close",()=>resolve(!received && !forcedTimeout));
        socket.setTimeout(2_000,()=>{forcedTimeout=true;socket.destroy();});
    }),"rejected peer");
}
const checks:string[]=[];
function check(name:string,value:unknown){assert.ok(value,name);checks.push(name);}
let alice:PinnedTlsTextTransport|undefined;
let bob:PinnedTlsTextTransport|undefined;
let wrongPin:PinnedTlsTextTransport|undefined;
try {
    const fixture=await next();
    const native=new NativeApplicationAuthority(parseRuntimeBootstrap(fixture.bootstrap,RUNTIME_SECURITY.roles.backend));
    const peers=fixture.peers as {alice:Peer;bob:Peer};
    const [alicePort,bobPort]=await Promise.all([reservePort(),reservePort()]);
    alice=new PinnedTlsTextTransport({serverName:peers.alice.server.serverName,server:peers.alice.server,client:peers.alice.client},[peerOptions("bob",peers.bob,bobPort)]);
    bob=new PinnedTlsTextTransport({serverName:peers.bob.server.serverName,server:peers.bob.server,client:peers.bob.client},[peerOptions("alice",peers.alice,alicePort)]);
    await alice.listen("127.0.0.1",alicePort); await bob.listen("127.0.0.1",bobPort);
    const aliceApp=new TextChatApplication(native,alice), bobApp=new TextChatApplication(native,bob);
    const aliceMessages:TextChatMessage[]=[], bobMessages:TextChatMessage[]=[];
    const read=await aliceApp.subscribe({sessionToken:fixture.readToken},"bob",message=>aliceMessages.push(message),()=>{});
    const bobRead=await bobApp.subscribe({sessionToken:fixture.bothToken},"alice",message=>bobMessages.push(message),()=>{});
    const text='{"command":"start-bidding","payload":"peer-authored text only"}';
    await aliceApp.send({sessionToken:fixture.sendToken},"bob",textChatMessage(randomUUID(),text));
    await eventually(()=>bobMessages.length===1);
    check("Real TLS peers deliver command-shaped content as plain text only",bobMessages[0]?.text===text);
    await assert.rejects(aliceApp.send({sessionToken:fixture.readToken},"bob",textChatMessage(randomUUID(),"wrong scope")));
    check("Native authority rejects send from a read-only session",bobMessages.length===1);
    await assert.rejects(aliceApp.subscribe({sessionToken:fixture.sendToken},"bob",()=>{},()=>{}));
    checks.push("Native authority rejects read from a send-only session");
    await assert.rejects(native.validate({sessionToken:"forged-browser-session",action:RUNTIME_SECURITY.scopes.chatRead}));
    checks.push("Private native validation rejects forged browser sessions");

    await bobApp.send({sessionToken:fixture.bothToken},"alice",textChatMessage(randomUUID(),"before revocation"));
    await eventually(()=>aliceMessages.length===1);
    await command("revokeRead");
    await timeout(read.closed,"idle subscription revocation");
    checks.push("Native revocation closes an idle application subscription over an established peer transport");
    await bobApp.send({sessionToken:fixture.bothToken},"alice",textChatMessage(randomUUID(),"after revocation"));
    check("Messages on the existing TLS peer connection are not delivered after read revocation",aliceMessages.length===1);

    const validFrame=frame({version:TEXT_CHAT.version,kind:TEXT_CHAT.messageKind,id:randomUUID(),text:"must not be delivered"});
    check("Peer server rejects a client without a certificate",await rejectedPeer(peers.bob,bobPort,undefined,validFrame));
    check("Peer server rejects a different certificate signed by the allowed issuer",await rejectedPeer(peers.bob,bobPort,peers.alice.wrongClient,validFrame));
    check("Peer server rejects a certificate from a different issuer",await rejectedPeer(peers.bob,bobPort,peers.bob.client,validFrame));
    check("Peer protocol rejects command variants",await rejectedPeer(peers.bob,bobPort,peers.alice.client,frame({version:TEXT_CHAT.version,kind:"command",id:randomUUID(),command:"trade"})));
    check("Peer protocol rejects unknown fields on text frames",await rejectedPeer(peers.bob,bobPort,peers.alice.client,frame({version:TEXT_CHAT.version,kind:TEXT_CHAT.messageKind,id:randomUUID(),text:"text",sessionToken:"untrusted-extra"})));
    const oversized=Buffer.alloc(4); oversized.writeUInt32BE(TEXT_TRANSPORT_LIMITS.maxFrameBytes+1);
    check("Peer protocol closes oversized frames before allocating their payload",await rejectedPeer(peers.bob,bobPort,peers.alice.client,oversized));
    check("Peer protocol rejects invalid UTF-8",await rejectedPeer(peers.bob,bobPort,peers.alice.client,Buffer.from([0,0,0,1,255])));
    check("Hostile peer frames caused no additional application text delivery",bobMessages.length===1);
    wrongPin=new PinnedTlsTextTransport({serverName:peers.alice.server.serverName,server:peers.alice.server,client:peers.alice.client},[{...peerOptions("bob",peers.bob,bobPort),serverCertificateSha256:"0".repeat(64)}]);
    await assert.rejects(wrongPin.send("bob",textChatMessage(randomUUID(),"wrong server pin")));
    checks.push("Outbound peer connection rejects a wrong exact server certificate pin");
    await command("revokeAll");
    await assert.rejects(aliceApp.send({sessionToken:fixture.sendToken},"bob",textChatMessage(randomUUID(),"after all revoked")));
    checks.push("Revocation prevents later send admission on an existing transport");
    bobRead.close();

    const sourceFiles=["backend/src/domain/text-chat.ts","backend/src/application/use-cases/chat/text-chat.ts","backend/src/infra/chat/pinned-tls-text-transport.ts","backend/src/infra/security/native-application-authority.ts","shared/security/application-authority.ts","src-tauri/crates/artgod-runtime-authority/Cargo.toml","src-tauri/crates/artgod-runtime-authority/Cargo.lock","src-tauri/crates/artgod-runtime-authority/examples/text_chat_fixture.rs","backend/scripts/verify-text-chat-security.ts"];
    const sources=Object.fromEntries(await Promise.all(sourceFiles.map(async file=>[file,createHash("sha256").update(await fs.readFile(path.join(root,file))).digest("hex")])));
    const evidence={node:process.version,tls:"TLSv1.3",assertions:checks.length,checks,sources,nativeFixtureBinarySha256:createHash("sha256").update(await fs.readFile(binary)).digest("hex"),boundaries:["Two loopback peers with synthetic independent PKIs; no public service or real user peer","Actual production native authority and its private mTLS validation/admission endpoint","No chat UI, production chat scope composition, peer discovery or durable delivery claim"]};
    await fs.writeFile(path.join(run,"evidence.json"),JSON.stringify(evidence,null,2)+"\n");
    console.log(JSON.stringify({run:path.relative(root,run),...evidence},null,2));
} finally {
    await Promise.allSettled([alice?.close(),bob?.close(),wrongPin?.close()]);
    const exited=child.exitCode === null && child.signalCode === null ? once(child,"exit") : Promise.resolve(); child.stdin.end();
    const kill=setTimeout(()=>child.kill("SIGTERM"),5_000);
    await exited; clearTimeout(kill);
    await fs.writeFile(path.join(run,"native-stderr.log"),stderr);
}

async function eventually(predicate:()=>boolean):Promise<void> {
    const deadline=Date.now()+5_000;
    while(!predicate()) {if(Date.now()>deadline)throw new Error("Text delivery did not arrive");await new Promise(resolve=>setTimeout(resolve,10));}
}
