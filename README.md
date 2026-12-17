# Lisdexanfetamina — protótipo pessoal

Controle pessoal de dose de lisdexanfetamina, laboratório e efeitos
colaterais, reaproveitando a lógica do fork omarchy-venvanse
(`doses.js` é o mesmo `Doses.js`, sem a linha `.pragma library`).

Sem fins comerciais. Sem servidor, sem conta, sem internet depois de
carregar: os dados ficam no `localStorage` do navegador do aparelho,
separados por perfil.

## O que tem

- Perfis separados no mesmo aparelho (ex.: você e um amigo), cada um
  com seu registro. Para o amigo usar no celular dele, ele instala o
  mesmo protótipo e os dados ficam lá.
- Marcar dose com um toque, ou "há 15/30/60 min"; desfazer e ajustar
  ±15 min.
- Laboratório, dose em mg e lote, herdados do dia anterior.
- Curva de efeito de 10 h com marcador de agora e tempo restante.
- Variáveis de hoje em um toque: faixa de horas de sono, café e
  proteína antes da dose. Registros antigos de sono/cafeína são
  aproveitados automaticamente, sem apagar dados.
- Check-in diário: 11 efeitos e 2 benefícios em escala 0–3, contexto
  rápido (exercício e folga) e nota.
- Dashboard semanal, comparação por laboratório com mínimo de 7 dias
  e padrões observados entre variáveis e efeitos. Um padrão só aparece
  com pelo menos 4 dias de cada lado e diferença média de 0,5 ponto ou
  mais; é associação descritiva, não causa nem diagnóstico.
- Exportar JSON (mesmo formato do plugin do Omarchy), CSV e resumo
  em texto; importar JSON mostra prévia com contagens, período, doses
  futuras e duplicatas antes de substituir o perfil atual. Dose futura
  não conta como tomada até o horário chegar; duplicatas são preservadas
  no JSON, mas só a última dose já ocorrida de cada dia de registro manda
  nas telas e resumos.
- Testes sintéticos da lógica de doses: `node tests/doses.test.mjs`.

## Como testar no celular

PWA instalável de verdade precisa ser servido por HTTPS. Opções:

1. **Teste rápido sem instalar:** abra o `index.html` junto do
   `doses.js` no navegador do celular. Funciona, mas sem ícone na
   tela inicial e sem offline garantido.
2. **Instalável:** hospede a pasta em qualquer hospedagem estática
   com HTTPS (GitHub Pages serve, num repositório seu), abra no
   Chrome do Android e toque em "Instalar app" / "Adicionar à tela
   inicial". Depois disso abre offline como app.
3. **Local na rede de casa:** sirva a pasta no PC
   (`python3 -m http.server`) e abra pelo IP local no celular.
   Sem HTTPS o service worker não registra, mas a tela funciona.

## Limites do protótipo

- Sem notificação de lembrete confiável: PWA no Android até consegue
  notificar com permissão, mas agendar para o fim do efeito sem
  servidor é frágil; no iPhone é ainda mais limitado.
- Dados no `localStorage`: limpar os dados do navegador apaga o
  registro. Exporte o JSON de vez em quando como backup.
- A curva é desenho aproximado, não medição. O app organiza o
  registro para a conversa com quem prescreve; não recomenda trocar
  de laboratório ou dose.
