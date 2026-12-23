package main

import (
	"os"

	"github.com/icodehq/icode-workbench/server/internal/botcli"
)

var version = "dev"

func main() {
	os.Exit(botcli.Run(version, os.Args[1:], os.Getenv, os.Stdin, os.Stdout, os.Stderr))
}
