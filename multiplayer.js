(() => {
  "use strict";
  const SERVER = "https://aerodynamiklabor.onrender.com";
  let socket = null, currentRoom = null, inviteCode = "";
  const style = document.createElement("style");
  style.textContent = `
    #r1mp-open{background:#ffab24;color:#14100a;border:0;padding:7px 12px;font:600 14px system-ui;cursor:pointer}
    #r1mp-panel{position:fixed;z-index:10000;inset:5vh  max(12px,calc((100vw - 520px)/2));max-height:90vh;overflow:auto;background:#111820;color:#e4eaf0;border:1px solid #394653;border-radius:12px;padding:18px;box-shadow:0 18px 70px #000b;font:14px/1.45 system-ui}
    #r1mp-panel[hidden]{display:none}
    #r1mp-panel h2{margin:0 0 12px;font-size:20px}#r1mp-panel label{display:block;margin:10px 0 4px;color:#aebdca}
    #r1mp-panel input,#r1mp-panel select{width:100%;padding:9px;background:#202a34;color:#fff;border:1px solid #465462;border-radius:6px}
    #r1mp-panel button{padding:9px 12px;border:0;border-radius:6px;background:#ffab24;color:#17120a;font-weight:700;cursor:pointer;margin:5px 5px 5px 0}
    #r1mp-panel button.secondary{background:#2b3946;color:#e4eaf0}#r1mp-status{color:#aebdca;min-height:22px}
    #r1mp-rooms{display:grid;gap:7px;margin-top:8px}.r1mp-room{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px;background:#202a34;border-radius:7px}
    #r1mp-players{padding-left:20px}.r1mp-code{font-size:20px;letter-spacing:3px;color:#ffbd55}
  `;
  document.head.append(style);
  const panel = document.createElement("section");
  panel.id = "r1mp-panel"; panel.hidden = true;
  panel.innerHTML = `
    <h2>R1 Multiplayer</h2>
    <div id="r1mp-status">Noch nicht verbunden.</div>
    <div id="r1mp-setup">
      <label for="r1mp-name">Dein Fahrername</label><input id="r1mp-name" maxlength="20" value="Fahrer">
      <label for="r1mp-mode">Spielmodus</label><select id="r1mp-mode"><option value="free">Freie Fahrt</option><option value="race">Rennen</option></select>
      <label for="r1mp-visibility">Lobby</label><select id="r1mp-visibility"><option value="public">Öffentlich</option><option value="private">Privat (Einladungscode)</option></select>
      <button id="r1mp-create">Lobby erstellen</button>
      <label for="r1mp-code">Mit Einladungscode beitreten</label><input id="r1mp-code" maxlength="6" placeholder="6-stelliger Code">
      <button id="r1mp-join-code" class="secondary">Beitreten</button>
      <h3>Öffentliche Lobbys</h3><div id="r1mp-rooms">Lade Lobbys …</div>
    </div>
    <div id="r1mp-inside" hidden>
      <p>Du bist in einer Lobby. Spieler: <strong id="r1mp-count">1/20</strong></p>
      <p id="r1mp-invite" hidden>Einladungscode: <span class="r1mp-code" id="r1mp-invite-code"></span></p>
      <ul id="r1mp-players"></ul>
      <button id="r1mp-leave" class="secondary">Lobby verlassen</button>
    </div>
    <button id="r1mp-close" class="secondary">Schließen</button>`;
  document.body.append(panel);
  const $ = (id) => document.getElementById(id);
  function status(message) { $("r1mp-status").textContent = message; }
  function showRoom(data) {
    currentRoom = data.room;
    $("r1mp-setup").hidden = true; $("r1mp-inside").hidden = false;
    $("r1mp-count").textContent = data.room.playerCount + "/" + data.room.maxPlayers;
    $("r1mp-players").replaceChildren();
    (data.players || []).forEach(p => { const li=document.createElement("li"); li.textContent=p.name + (p.id===data.room.hostId ? " (Host)" : ""); $("r1mp-players").append(li); });
    const isPrivate = data.room.visibility === "private";
    $("r1mp-invite").hidden = !isPrivate;
    if (isPrivate && inviteCode) $("r1mp-invite-code").textContent=inviteCode;
  }
  function renderRooms(rooms) {
    const root=$("r1mp-rooms"); root.replaceChildren();
    if (!rooms.length) { root.textContent="Noch keine öffentlichen Lobbys vorhanden."; return; }
    rooms.forEach(room => {
      const row=document.createElement("div"); row.className="r1mp-room";
      const info=document.createElement("span"); info.textContent=room.name+" · "+(room.mode==="race"?"Rennen":"Freifahrt")+" · "+room.playerCount+"/"+room.maxPlayers;
      const btn=document.createElement("button"); btn.textContent="Beitreten"; btn.disabled=room.playerCount>=room.maxPlayers;
      btn.addEventListener("click",()=>join({roomId:room.id})); row.append(info,btn); root.append(row);
    });
  }
  function connect() {
    if (socket?.connected) { status("Verbunden mit dem Multiplayer-Server."); socket.emit("rooms:request"); return; }
    status("Verbinde mit Render …");
    const script=document.createElement("script");
    script.src=SERVER+"/socket.io/socket.io.js";
    script.onload=()=>{
      socket=window.io(SERVER,{transports:["websocket","polling"],reconnection:true});
      socket.on("connect",()=>{status("Verbunden. Öffentliche Lobbys werden geladen.");socket.emit("rooms:request");});
      socket.on("connect_error",e=>status("Verbindung fehlgeschlagen: "+e.message));
      socket.on("disconnect",()=>status("Verbindung unterbrochen – erneuter Versuch …"));
      socket.on("rooms:list",renderRooms);
      socket.on("room:state",showRoom);
      socket.on("player:left",()=>{ if(currentRoom) socket.emit("rooms:request"); });
      socket.on("player:joined",()=>{});
      socket.on("player:state",()=>{ /* Remote-Fahrzeugdarstellung folgt im nächsten Integrationsschritt. */ });
    };
    script.onerror=()=>status("Socket.IO-Client konnte nicht geladen werden.");
    document.head.append(script);
  }
  function join(args) {
    if (!socket?.connected) return status("Noch nicht mit dem Server verbunden.");
    socket.emit("room:join",{...args,playerName:$("r1mp-name").value.trim()||"Fahrer",vehicle:"r1"},res=>{
      if(!res?.ok) status(res?.error||"Beitritt fehlgeschlagen.");
      else { currentRoom=res.room; status("Lobby beigetreten."); }
    });
  }
  $("r1mp-open").addEventListener("click",()=>{panel.hidden=false;connect();});
  $("r1mp-close").addEventListener("click",()=>panel.hidden=true);
  $("r1mp-create").addEventListener("click",()=>{
    if(!socket?.connected) return status("Noch nicht verbunden.");
    socket.emit("room:create",{mode:$("r1mp-mode").value,visibility:$("r1mp-visibility").value,playerName:$("r1mp-name").value.trim()||"Fahrer",vehicle:"r1",maxPlayers:20},res=>{
      if(!res?.ok) status(res?.error||"Lobby konnte nicht erstellt werden.");
      else { currentRoom=res.room; inviteCode=res.room.code||""; status("Lobby erstellt."); if(inviteCode){$("r1mp-invite").hidden=false;$("r1mp-invite-code").textContent=inviteCode;} }
    });
  });
  $("r1mp-join-code").addEventListener("click",()=>join({code:$("r1mp-code").value}));
  $("r1mp-leave").addEventListener("click",()=>{socket?.emit("room:leave");currentRoom=null;inviteCode="";$("r1mp-setup").hidden=false;$("r1mp-inside").hidden=true;status("Lobby verlassen.");socket?.emit("rooms:request");});
  const header=document.querySelector("header");
  if(header){const btn=document.createElement("button");btn.id="r1mp-open";btn.type="button";btn.textContent="Multiplayer";header.append(btn);}
})();
