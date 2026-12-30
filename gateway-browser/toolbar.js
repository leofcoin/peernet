const api=window.peernetBrowser
const address=document.querySelector('#address'),status=document.querySelector('#status'),back=document.querySelector('#back'),forward=document.querySelector('#forward')
document.querySelector('#navigation').addEventListener('submit',event=>{event.preventDefault();void api.navigate(address.value.trim())})
back.onclick=()=>void api.back()
forward.onclick=()=>void api.forward()
document.querySelector('#reload').onclick=()=>void api.reload()
api.onState(state=>{if(document.activeElement!==address&&state.address)address.value=state.address;back.disabled=!state.back;forward.disabled=!state.forward;status.textContent=state.message||(state.loading?'Loading through peer…':'HTTPS gateway');status.title=status.textContent})
