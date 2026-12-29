// Loaded only by explicit local synthetic acceptance, never by the server.
// The approved test files inject mock fetch clients/fixtures and use in-process
// Fastify injection. Any unmocked network call must fail rather than transmit.
import net from 'node:net';
globalThis.fetch=async()=>{throw new Error('Synthetic commercial acceptance blocks unmocked fetch');};
net.Socket.prototype.connect=function(){throw new Error('Synthetic commercial acceptance blocks sockets');};
