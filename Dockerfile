# Imagem oficial do Playwright: já traz o Chromium e as dependências de sistema.
# A versão da imagem DEVE ser igual à do pacote "playwright" no package.json.
FROM mcr.microsoft.com/playwright:v1.64.1-noble
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
EXPOSE 8080
# Xvfb: tela virtual para o Chromium rodar com janela real (o ML bloqueia login headless)
CMD ["xvfb-run", "-a", "--server-args=-screen 0 1920x1080x24", "npm", "run", "web"]
