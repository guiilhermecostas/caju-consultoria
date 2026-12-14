// Página "sem conexão" do app: quando a internet volta, abre o painel sozinho.
window.addEventListener('online', () => location.replace('/admin/'));
