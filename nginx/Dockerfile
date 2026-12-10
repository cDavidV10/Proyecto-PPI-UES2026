FROM nginx:1.27-alpine

RUN apk add --no-cache openssl curl \
 && mkdir -p /etc/nginx/certs \
 && openssl req -x509 -nodes -days 3650 -newkey rsa:2048 \
      -keyout /etc/nginx/certs/server.key \
      -out /etc/nginx/certs/server.crt \
      -subj "/C=SV/ST=San Salvador/L=San Salvador/O=UES/OU=PPI2026/CN=ues-mensajeria" \
      -addext "subjectAltName=DNS:ues-mensajeria,DNS:localhost,IP:127.0.0.1,IP:10.77.7.70,IP:10.77.7.71,IP:10.77.7.72,IP:10.77.7.73,IP:10.77.7.101" \
      -addext "basicConstraints=critical,CA:TRUE" \
      -addext "keyUsage=critical,digitalSignature,keyEncipherment,keyCertSign" \
      -addext "extendedKeyUsage=serverAuth"

COPY nginx.conf /etc/nginx/nginx.conf

EXPOSE 80 9443