import React,{useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {api,list,setSession,type Movie,type Screening,type Seat,type Reservation,type Review,type Notice,type Session,type User,type Payment} from './api';
import './style.css';
function App(){
 const [page,setPage]=useState('home'),[movies,setMovies]=useState<Movie[]>([]),[query,setQuery]=useState(''),[movie,setMovie]=useState<Movie|null>(null),[shows,setShows]=useState<Screening[]>([]),[show,setShow]=useState<Screening|null>(null),[seats,setSeats]=useState<Seat[]>([]),[taken,setTaken]=useState<Seat[]>([]),[user,setUser]=useState<User|null>(null),[tickets,setTickets]=useState<Reservation[]>([]),[reviews,setReviews]=useState<Review[]>([]),[notices,setNotices]=useState<Notice[]>([]),[message,setMessage]=useState(''),[busy,setBusy]=useState(false),[register,setRegister]=useState(false),[editing,setEditing]=useState<Movie|null>(null),[seatReady,setSeatReady]=useState(false);
 async function run(fn:()=>Promise<void>){setMessage('');setBusy(true);try{await fn();}catch(e){setMessage(e instanceof Error?e.message:String(e));}finally{setBusy(false);}}
 async function refreshMovies(){setMovies(await list<Movie>('/movies'));}
 useEffect(()=>{void run(refreshMovies);},[]);
 async function openMovie(m:Movie){
  setMovie(m);setPage('movie');setShows([]);setReviews([]);setShow(null);
  await run(async()=>{const [a,b]=await Promise.allSettled([list<Screening>(`/screenings?movieId=${m.id}`),list<Review>(`/reviews/movie/${m.id}`)]);if(a.status==='fulfilled')setShows(a.value);if(b.status==='fulfilled')setReviews(b.value);if(a.status==='rejected'||b.status==='rejected')throw new Error('Projekcije ali ocene trenutno niso dostopne.');});
 }
 async function choose(s:Screening){
  setShow(s);setSeats([]);setTaken([]);setSeatReady(false);setPage('booking');
  await run(async()=>{
   const map=await api<{seats:{seat:string;free:boolean}[]}>(`/screenings/${s.id}/seats`);
   const booked=await api<{seats:Seat[]}>(`/reservations/screenings/${s.id}/seats`);
   setTaken([...booked.seats,...map.seats.filter(x=>!x.free).map(x=>({row:x.seat.charCodeAt(0)-64,number:Number(x.seat.slice(1))}))]);setSeatReady(true);
  });
 }
 async function login(e:React.FormEvent<HTMLFormElement>){
  e.preventDefault();const f=new FormData(e.currentTarget);const email=String(f.get('email')),password=String(f.get('password')),name=String(f.get('name')||'');
  await run(async()=>{if(register)await api('/users/register','POST',{name,email,password});const result=await api<Session>('/users/login','POST',{email,password});setSession(result);setUser(result.user);setPage(show?'booking':'home');setRegister(false);});
 }
 async function loadTickets(){setPage('tickets');if(user)await run(async()=>setTickets(await list<Reservation>(`/reservations?userId=${user.id}`)));}
 async function book(){
  if(!user){setPage('login');return;}if(!show||!seats.length||!seatReady)return;
  await run(async()=>{await api<Reservation>('/reservations','POST',{screeningId:show.id,seats});setSeats([]);setShow(null);setPage('tickets');setTickets(await list<Reservation>(`/reservations?userId=${user.id}`));setMessage('Rezervacija ustvarjena.');});
 }
 async function changeTicket(r:Reservation,pay:boolean){
  if(!user)return;
  await run(async()=>{
   const payments=(await api<{items:Payment[]}>(`/payments/reservation/${r.id}`)).items;
   const own=payments.filter(p=>p.userId===user.id);
   const paid=own.find(p=>p.status==='paid');
   if(pay){
    let reservationPaid=false;
    if(!paid){
     const screening=await api<Screening>(`/screenings/${r.screeningId}`);
     const amount=Math.round(screening.price*r.seats.length*100)/100;
     if(amount>0){
      const p=own.find(x=>(x.status==='pending'||x.status==='failed')&&x.amount===amount&&x.method==='paypal')??await api<Payment>('/payments','POST',{reservationId:r.id,userId:user.id,amount,method:'paypal'});
      reservationPaid=(await api<{reservationPaid:boolean}>(`/payments/${p.id}/pay`,'PUT',{})).reservationPaid;
     }
    }
    // payments marks the reservation as paid, we only do it here if nothing was paid now or that call failed
    if(!reservationPaid)await api(`/reservations/${r.id}/pay`,'POST');
    setMessage('Plačilo potrjeno.');
   }else{
    if(paid)throw new Error('Plačane rezervacije ni mogoče preklicati. Najprej dokončaj potrditev plačila.');
    await api(`/reservations/${r.id}`,'DELETE');setMessage('Rezervacija preklicana.');
   }
   setTickets(await list<Reservation>(`/reservations?userId=${user.id}`));
  });
 }
 async function openNotices(){setPage('notices');if(user)await run(async()=>setNotices(await list<Notice>(`/notifications/user/${user.id}`)));}
 async function review(e:React.FormEvent<HTMLFormElement>){e.preventDefault();if(!movie||!user)return;const f=new FormData(e.currentTarget);const rating=Number(f.get('rating')),comment=String(f.get('comment'));await run(async()=>{await api('/reviews','POST',{movieId:movie.id,rating,comment});setReviews(await list<Review>(`/reviews/movie/${movie.id}`));});}
 async function saveMovie(e:React.FormEvent<HTMLFormElement>){
  e.preventDefault();const f=new FormData(e.currentTarget);const body={title:String(f.get('title')),genre:String(f.get('genre')),duration:Number(f.get('duration')),description:String(f.get('description')),posterUrl:String(f.get('posterUrl')||'')||null};
  await run(async()=>{await api(editing?`/movies/${editing.id}`:'/movies',editing?'PUT':'POST',body);setEditing(null);await refreshMovies();setMessage('Film shranjen.');});
 }
 async function deleteMovie(m:Movie){if(!window.confirm(`Izbrišem ${m.title}?`))return;await run(async()=>{await api(`/movies/${m.id}`,'DELETE');setEditing(null);await refreshMovies();});}
 const same=(a:Seat,b:Seat)=>a.row===b.row&&a.number===b.number;
 const filtered=movies.filter(m=>`${m.title} ${m.genre}`.toLowerCase().includes(query.toLowerCase()));
 return <><header><button className="brand" onClick={()=>setPage('home')}>CINEMA<span>GO</span></button><nav><button onClick={()=>setPage('home')}>Filmi</button><button onClick={loadTickets}>Moje vstopnice</button><button onClick={openNotices}>Obvestila</button>{user?.role==='admin'&&<button onClick={()=>{setEditing(null);setPage('admin');}}>Upravljanje filmov</button>}</nav><button className="outline" onClick={()=>{if(user){setSession(null);setUser(null);setTickets([]);setNotices([]);setShow(null);setMovie(null);setPage('home');}else setPage('login');}}>{user?'Odjava':'Prijava'}</button></header><main>{message&&<div role="status" className="message">{message}</div>}{busy&&<p role="status">Nalaganje …</p>}
 {page==='home'&&<><section className="hero"><small>VELIKO PLATNO. VELIKE ZGODBE.</small><h1>Naslednja zgodba<br/>se začne <em>tukaj.</em></h1><p>Izberi film, rezerviraj sedež in uživaj v kinu.</p><a className="primary" href="#films">Razišči filme ↓</a></section><div className="sectionhead" id="films"><h2>Na sporedu</h2><input placeholder="Poišči film ali žanr" aria-label="Iskanje" value={query} onChange={e=>setQuery(e.target.value)}/></div><div className="movies">{filtered.map((m,i)=><button className="movie" key={m.id} onClick={()=>openMovie(m)}><div className={`poster p${i%4}`}>{m.posterUrl?<img src={m.posterUrl} alt={m.title}/>:<><span>CG / {String(i+1).padStart(2,'0')}</span><strong>{m.title}</strong></>}</div><div className="movieinfo"><strong>{m.title}</strong><small>{m.genre} · {m.duration} min</small></div></button>)}</div>{!filtered.length&&!busy&&<p>Ni filmov za prikaz.</p>}</>}
 {page==='movie'&&movie&&<><button className="outline" onClick={()=>setPage('home')}>← Filmi</button><section className="detail"><small>{movie.genre} · {movie.duration} min</small><h1>{movie.title}</h1><p>{movie.description}</p></section><h2>Termini projekcij</h2><div className="actions">{shows.map(s=><button className="primary" key={s.id} onClick={()=>choose(s)}>{new Date(s.startsAt).toLocaleString('sl-SI')} · {s.hall} · {s.price.toFixed(2)} €</button>)}</div>{!shows.length&&<p>Ni razpoložljivih terminov.</p>}<h2>Ocene in komentarji</h2>{reviews.map(r=><article key={r.id}>{'★'.repeat(Math.max(0,Math.min(5,r.rating)))}<p>{r.comment}</p></article>)}{user&&<form onSubmit={review}><label>Ocena<select name="rating">{[5,4,3,2,1].map(n=><option key={n}>{n}</option>)}</select></label><label>Komentar<textarea name="comment" required/></label><button disabled={busy}>Objavi oceno</button></form>}</>}
 {page==='booking'&&show&&<><button className="outline" onClick={()=>setPage('movie')}>← Podrobnosti</button><h1>Izberi sedeže</h1><p>{movie?.title} · {show.hall}</p><div className="screen">PLATNO</div>{!seatReady||!show.seatRows||!show.seatsPerRow?<p>Podatki o velikosti dvorane niso na voljo.</p>:<div className="seatgrid" style={{gridTemplateColumns:`repeat(${show.seatsPerRow}, minmax(28px, 44px))`}}>{Array.from({length:(show.seatRows||0)*(show.seatsPerRow||0)},(_,i)=>{const s={row:Math.floor(i/show.seatsPerRow!)+1,number:i%show.seatsPerRow!+1};const selected=seats.some(x=>same(x,s));const unavailable=taken.some(x=>same(x,s));return <button key={i} disabled={unavailable||busy} aria-pressed={selected} className={selected?'selected':''} onClick={()=>setSeats(old=>selected?old.filter(x=>!same(x,s)):old.length<10?[...old,s]:old)}>{s.row}-{s.number}</button>;})}</div>}<p>Izbrani sedeži: {seats.map(s=>`${s.row}-${s.number}`).join(', ')||'-'}</p><button className="primary" disabled={!seats.length||busy||!seatReady} onClick={book}>{user?'Rezerviraj':'Prijavi se za rezervacijo'}</button></>}
 {page==='login'&&<section className="auth"><h1>{register?'Registracija':'Prijava'}</h1><form onSubmit={login}>{register&&<label>Ime<input name="name" required maxLength={100}/></label>}<label>E-pošta<input name="email" type="email" required/></label><label>Geslo<input name="password" type="password" required minLength={6} maxLength={128}/></label><button className="primary" disabled={busy}>{register?'Ustvari račun':'Prijavi se'}</button></form><button className="outline" onClick={()=>setRegister(!register)}>{register?'Že imaš račun?':'Ustvari račun'}</button></section>}
 {page==='tickets'&&<><h1>Moje vstopnice</h1>{!user?<button onClick={()=>setPage('login')}>Prijavi se</button>:tickets.length?tickets.map(t=><article key={t.id}><small>REZERVACIJA #{t.id}</small><h3>Projekcija {t.screeningId} · {t.status}</h3><p>Sedeži: {t.seats.map(s=>`${s.row}-${s.number}`).join(', ')}</p>{t.status==='pending'&&<div className="actions"><button disabled={busy} onClick={()=>changeTicket(t,true)}>Simulirano plačilo</button><button disabled={busy} className="outline" onClick={()=>changeTicket(t,false)}>Prekliči</button></div>}</article>):<p>Še nimaš rezervacij.</p>}</>}
 {page==='admin'&&user?.role==='admin'&&<><h1>Upravljanje filmov</h1><form key={editing?.id??'new'} onSubmit={saveMovie}><label>Naslov<input name="title" defaultValue={editing?.title??''} required maxLength={200}/></label><label>Žanr<input name="genre" defaultValue={editing?.genre??''} required maxLength={100}/></label><label>Trajanje (min)<input name="duration" type="number" min="1" max="1000" defaultValue={editing?.duration??90} required/></label><label>Opis<textarea name="description" defaultValue={editing?.description??''} required maxLength={5000}/></label><label>URL plakata<input name="posterUrl" type="url" defaultValue={editing?.posterUrl??''}/></label><button disabled={busy}>{editing?'Shrani spremembe':'Dodaj film'}</button>{editing&&<button type="button" className="outline" onClick={()=>setEditing(null)}>Prekliči urejanje</button>}</form>{movies.map(m=><article key={m.id}><h3>{m.title}</h3><div className="actions"><button onClick={()=>setEditing(m)}>Uredi</button><button disabled={busy} className="outline" onClick={()=>deleteMovie(m)}>Izbriši</button></div></article>)}</>}
 {page==='notices'&&<><h1>Obvestila</h1>{!user?<button onClick={()=>setPage('login')}>Prijavi se</button>:notices.length?notices.map(n=><article key={n.id}>{n.message}</article>):<p>Ni novih obvestil.</p>}</>}
 </main><footer>CinemaGo · M3D · Študentski projekt</footer></>;
}
createRoot(document.getElementById('root')!).render(<App/>);
