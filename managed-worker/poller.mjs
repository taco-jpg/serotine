// Internal Durable Object controller. An alarm never generates a reply, sends
// external notifications, creates an identity or accepts an invitation.
// The caller restores the same encrypted profile and passes its DO storage.
// A single instance must own both MCP invocation and alarm processing.
export class ManagedPoller {
  #busy=false;
  constructor(storage,client){
    if(typeof storage?.setAlarm!=='function'||typeof storage?.getAlarm!=='function'||typeof client?.step!=='function'||typeof client?.invoke!=='function')throw Error('Poller configuration unavailable');
    this.storage=storage;this.client=client;
  }
  // Explicit internal activation only; do not reset a persisted existing alarm.
  async arm(){if(await this.storage.getAlarm()===null)await this.storage.setAlarm(Date.now()+1000);}
  async alarm(){
    if(this.#busy){await this.storage.setAlarm(Date.now()+2000);return {worked:false};}
    this.#busy=true;
    try{
      // Set a durable recovery alarm BEFORE an await into relay/network/crypto.
      // On abrupt termination the next wake resumes the encrypted staged page.
      await this.storage.setAlarm(Date.now()+30000);
      const result=await this.client.step();
      await this.storage.setAlarm(Date.now()+(result.done?10000:1000));
      return {worked:true,done:result.done===true};
    }catch{
      // No content or exception strings cross the scheduling boundary.
      await this.storage.setAlarm(Date.now()+30000);
      return {worked:false};
    }finally{this.#busy=false;}
  }
  async invoke(role,name,args,recheck){
    if(this.#busy)throw Error('Managed operation busy');
    this.#busy=true;
    try{return await this.client.invoke(role,name,args,recheck);}
    finally{this.#busy=false;}
  }
}
