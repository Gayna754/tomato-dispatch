FROM node:24-alpine
WORKDIR /app
COPY package.json ./
COPY src ./src
ENV PORT=3000 DATABASE_PATH=/data/tomato.sqlite
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 3000
CMD ["node","src/server.js"]
