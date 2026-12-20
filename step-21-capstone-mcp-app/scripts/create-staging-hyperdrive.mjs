import {readFileSync} from "node:fs"
import {spawnSync} from "node:child_process"
const config=JSON.parse(readFileSync("hyperdrive.json","utf8").replace(/^\uFEFF/,""))
const o=config.origin
if(config.name!=="learn-mcp-step-21-staging-db"||o.host!=="ep-purple-cloud-bff94jqa.c-5.us-west-2.aws.neon.tech"||o.user!=="inventory_staging"||o.database!=="inventory"||config.caching.disabled!==true||!o.password||o.password==="PASTE-PASSWORD-HERE")throw new Error("Check the staging template and replace only the password placeholder.")
const child=spawnSync(process.execPath,["node_modules/cf/bin/cf","hyperdrive","create","--body",JSON.stringify(config)],{encoding:"utf8",windowsHide:true})
if(child.status!==0){console.error("Cloudflare could not create the staging binding. No credential output shown. Verify the Neon login and contact the agent.");process.exit(1)}
console.log("Staging Hyperdrive created. Delete hyperdrive.json and tell the agent it is ready.")
