// Only called by the Windows packer with a private staged, tracked renderer
// source tree and sanitized subprocess environment. Never reads .env files.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
const [source,destination]=process.argv.slice(2),desktop=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
if(process.argv.length!==4||!path.isAbsolute(source)||!path.isAbsolute(destination)||!fs.statSync(source).isDirectory()||fs.existsSync(destination))throw Error('Invalid private renderer staging paths');
const root=fs.realpathSync(source),out=path.join(fs.realpathSync(path.dirname(destination)),path.basename(destination));
await build({root,configFile:false,envFile:false,publicDir:false,base:'./',plugins:[react()],
 resolve:{alias:{react:path.join(desktop,'node_modules','react'),'react-dom':path.join(desktop,'node_modules','react-dom')}},
 build:{outDir:out,emptyOutDir:false,target:'es2022',sourcemap:false},logLevel:'error'});

// Only the reviewed tracked AudioWorklet is copied; no arbitrary public tree.
const worklet=path.join(root,'public','local-speech-processor.js');
if(fs.existsSync(worklet)){const st=fs.lstatSync(worklet);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size<1||st.size>65536)throw Error('Invalid local AudioWorklet');fs.copyFileSync(worklet,path.join(out,'local-speech-processor.js'),fs.constants.COPYFILE_EXCL);}
