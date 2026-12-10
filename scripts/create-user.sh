#!/usr/bin/env bash
# Creates a sign-in user in the CMA Desk user pool, or sets a new password for one that exists.
#
#   scripts/create-user.sh <user name>
#
# Run it yourself in a terminal. The password is typed twice and goes to the AWS CLI on
# standard input (the --password argument below is the path file:///dev/stdin, not the
# password): it is never a command argument, an exported variable, a file on disk or a line
# of output. The pool asks for 12 or more characters with upper case, lower case and a digit.
set -u
# shellcheck disable=SC1091
. "$(dirname "${BASH_SOURCE[0]}")/deploy.sh"
load_env || exit 1

user=${1:-}
# "@" lets the name have the form of an email address. The pool has no email alias, so the
# name is stored as typed and nothing is sent to that address.
if ! [[ "$user" =~ ^[A-Za-z0-9._@-]{1,64}$ ]]; then
  echo "usage: $0 <user name>   (letters, digits, dot, underscore, hyphen and @)" >&2
  exit 2
fi
if [ ! -t 0 ]; then
  echo "run this in a terminal: the password is typed, not piped" >&2
  exit 2
fi
pool=$(stack_output "$CORE_STACK" UserPoolId)
if [ -z "$pool" ]; then echo "deploy core first: UserPoolId is missing" >&2; exit 1; fi

read -rs -p "Password for $user: " first; echo
read -rs -p "Once more: " second; echo
if [ -z "$first" ] || [ "$first" != "$second" ]; then
  echo "the two entries are empty or differ; nothing was changed" >&2
  exit 1
fi
unset second

if aws cognito-idp admin-get-user --region "$AWS_REGION" --user-pool-id "$pool" --username "$user" >/dev/null 2>&1; then
  echo "user $user exists: setting a new password"
else
  # no message is sent; the temporary password Cognito makes is replaced below
  aws cognito-idp admin-create-user --region "$AWS_REGION" --user-pool-id "$pool" --username "$user" \
    --message-action SUPPRESS >/dev/null || exit 1
  echo "user $user created"
fi

# printf is a shell builtin, so the password is in no process's arguments
if printf '%s' "$first" \
    | aws cognito-idp admin-set-user-password --region "$AWS_REGION" --user-pool-id "$pool" --username "$user" \
        --permanent --password file:///dev/stdin; then
  echo "password set. Sign in at the CMA Desk address as $user."
else
  echo "the password was not set (see the message above). Run this script again with another password." >&2
  exit 1
fi
